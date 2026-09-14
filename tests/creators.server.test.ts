import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, work, workCreator, series, seriesWork } from "../app/db/schema";
import { creatorDetail, deleteCreator, listAllCreators, renameCreator } from "../app/lib/creators.server";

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

test("creatorDetail returns the creator with their works and series names", () => {
  const db = createTestDb();
  const { brust } = seed(db);
  const [s] = db.insert(series).values({ name: "Dragaera", mediaType: "book" }).returning().all();
  const jhereg = db.select().from(work).all().find((w) => w.title === "Jhereg")!;
  db.insert(seriesWork).values({ seriesId: s.id, workId: jhereg.id }).run();

  const detail = creatorDetail(db, brust.id)!;
  expect(detail.name).toBe("Steven Brust");
  expect(detail.works.map((w) => w.title)).toEqual(["Jhereg", "Yendi"]);
  expect(detail.works.find((w) => w.title === "Jhereg")?.seriesNames).toBe("Dragaera");
  expect(detail.works.find((w) => w.title === "Yendi")?.seriesNames).toBeNull();
  expect(detail.works[0].role).toBe("author");
});

test("creatorDetail returns null for an unknown id", () => {
  const db = createTestDb();
  expect(creatorDetail(db, 999999)).toBeNull();
});

test("renameCreator renames, and refuses a name another creator already uses", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  renameCreator(db, mignola.id, "  Michael   Mignola  ");
  expect(creatorDetail(db, mignola.id)?.name).toBe("Michael Mignola");

  expect(() => renameCreator(db, brust.id, "michael mignola")).toThrow(/already/i);
  expect(() => renameCreator(db, brust.id, "   ")).toThrow(/name/i);
  expect(() => renameCreator(db, 999999, "Nobody")).toThrow(/not found/i);
  expect(creatorDetail(db, brust.id)?.name).toBe("Steven Brust");
});

test("renameCreator allows a creator to keep its own name with different spacing", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  renameCreator(db, mignola.id, "Mike  Mignola");
  expect(creatorDetail(db, mignola.id)?.name).toBe("Mike Mignola");
});

test("deleteCreator removes a creator with no works and refuses one with works", () => {
  const db = createTestDb();
  const { brust, orphan } = seed(db);
  deleteCreator(db, orphan.id);
  expect(creatorDetail(db, orphan.id)).toBeNull();

  expect(() => deleteCreator(db, brust.id)).toThrow(/works/i);
  expect(creatorDetail(db, brust.id)).not.toBeNull();
  expect(() => deleteCreator(db, 999999)).toThrow(/not found/i);
});
