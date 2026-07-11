import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { work } from "../app/db/schema";

function hits(db: ReturnType<typeof createTestDb>, q: string) {
  return db.$client
    .prepare("SELECT entity_type, entity_id FROM search_index WHERE search_index MATCH ?")
    .all(`content:"${q}"`) as { entity_type: string; entity_id: number }[];
}

test("insert, update, delete keep search_index in sync", () => {
  const db = createTestDb();
  const [w] = db.insert(work).values({ title: "The Incrementalists" }).returning().all();
  expect(hits(db, "incrementalists")).toEqual([{ entity_type: "work", entity_id: w.id }]);

  db.$client.prepare("UPDATE work SET title='Skyfall' WHERE id=?").run(w.id);
  expect(hits(db, "incrementalists")).toHaveLength(0);
  expect(hits(db, "skyfall")).toHaveLength(1);

  db.$client.prepare("DELETE FROM work WHERE id=?").run(w.id);
  expect(hits(db, "skyfall")).toHaveLength(0);
});
