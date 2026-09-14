import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, work, workCreator } from "../app/db/schema";
import { listAllCreators } from "../app/lib/creators.server";

function seed(db: ReturnType<typeof createTestDb>) {
  const [mignola] = db.insert(creator).values({ name: "Mike Mignola" }).returning().all();
  const [brust] = db.insert(creator).values({ name: "Steven Brust" }).returning().all();
  const [orphan] = db.insert(creator).values({ name: "Zed Nobody" }).returning().all();
  const [w1] = db.insert(work).values({ title: "Hellboy" }).returning().all();
  const [w2] = db.insert(work).values({ title: "Jhereg" }).returning().all();
  const [w3] = db.insert(work).values({ title: "Yendi" }).returning().all();
  db.insert(workCreator).values({ workId: w1.id, creatorId: mignola.id }).run();
  db.insert(workCreator).values({ workId: w2.id, creatorId: brust.id }).run();
  db.insert(workCreator).values({ workId: w3.id, creatorId: brust.id }).run();
  return { mignola, brust, orphan };
}

test("listAllCreators counts works and includes creators with none", () => {
  const db = createTestDb();
  const { orphan } = seed(db);
  const rows = listAllCreators(db);
  expect(rows.map((r) => [r.name, r.workCount])).toEqual([
    ["Mike Mignola", 1], ["Steven Brust", 2], ["Zed Nobody", 0],
  ]);
  expect(rows.find((r) => r.id === orphan.id)?.workCount).toBe(0);
});

test("listAllCreators filters by name, escaping LIKE wildcards", () => {
  const db = createTestDb();
  seed(db);
  db.insert(creator).values({ name: "100% Cotton" }).run();
  expect(listAllCreators(db, { q: "brust" }).map((r) => r.name)).toEqual(["Steven Brust"]);
  // A bare % must not match every row — see likeContains in series.server.ts.
  expect(listAllCreators(db, { q: "%" }).map((r) => r.name)).toEqual(["100% Cotton"]);
});

test("listAllCreators can show only creators with no works", () => {
  const db = createTestDb();
  seed(db);
  expect(listAllCreators(db, { works: "none" }).map((r) => r.name)).toEqual(["Zed Nobody"]);
});

test("listAllCreators sorts by work count descending", () => {
  const db = createTestDb();
  seed(db);
  expect(listAllCreators(db, { sort: "workCount", dir: "desc" }).map((r) => r.name))
    .toEqual(["Steven Brust", "Mike Mignola", "Zed Nobody"]);
});
