import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, series, workCreator } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { leadCreators, seriesLeadCreators } from "../app/lib/creators.server";

function add(db: ReturnType<typeof createTestDb>, title: string, authors: string[], seriesPosition?: number) {
  return ingestCandidate(db, {
    provider: "t", externalId: title, title, authors, isbns: [], ...(seriesPosition ? { seriesName: "Salt Roads", seriesPosition } : {}),
  }).workId;
}

test("leadCreators gives each book its first author, ahead of anyone else credited", () => {
  const db = createTestDb();
  const artist = db.insert(creator).values({ name: "Cy Ink" }).returning({ id: creator.id }).get().id;
  const fog = add(db, "Fog", []);
  db.insert(workCreator).values({ workId: fog, creatorId: artist, role: "artist" }).run();
  expect(leadCreators(db, [fog]).get(fog)).toBe("Cy Ink");
  const writer = db.insert(creator).values({ name: "Zed Quill" }).returning({ id: creator.id }).get().id;
  db.insert(workCreator).values({ workId: fog, creatorId: writer, role: "author" }).run();
  const pair = add(db, "Night Ferry", ["Zoe Vale", "Ada Quill"]);
  const none = add(db, "Paper Moons", []);
  const leads = leadCreators(db, [fog, pair, none]);
  expect(leads.get(fog)).toBe("Zed Quill");
  expect(leads.get(pair)).toBe("Zoe Vale");
  expect(leads.has(none)).toBe(false);
});

test("seriesLeadCreators gives a series the author most of its books share", () => {
  const db = createTestDb();
  add(db, "Salt 1", ["Guest Hand"], 1); add(db, "Salt 2", ["Ada Quill"], 2); add(db, "Salt 3", ["Ada Quill"], 3);
  const id = db.select().from(series).get()!.id;
  expect(seriesLeadCreators(db, [id]).get(id)).toBe("Ada Quill");
  expect(seriesLeadCreators(db, []).size).toBe(0);
});
