import { expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../app/db/client.server";
import { creator, follow, followSuppression, work, workCreator, series, seriesWork } from "../app/db/schema";
import {
  addCreatorToWork, creatorDetail, creatorsNotOnWork, creatorsOtherThan, deleteCreator, listAllCreators, renameCreator,
  removeCreatorFromWork, setWorkCreatorRole,
} from "../app/lib/creators.server";
import { WORK_CREATOR_ROLES } from "../app/lib/roles";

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

  expect(() => renameCreator(db, brust.id, "michael mignola"))
    .toThrow(new RegExp(`already.*\\(id ${mignola.id}\\).*will not combine`, "i"));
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

test("deleteCreator also removes the creator's follow and follow suppression", () => {
  const db = createTestDb();
  const { orphan } = seed(db);
  const [f] = db.insert(follow).values({ targetType: "creator", targetId: orphan.id }).returning().all();
  db.insert(followSuppression).values({ targetType: "creator", targetId: orphan.id }).run();

  deleteCreator(db, orphan.id);

  expect(creatorDetail(db, orphan.id)).toBeNull();
  expect(db.select().from(follow).where(eq(follow.id, f.id)).all()).toHaveLength(0);
  expect(
    db.select().from(followSuppression)
      .where(and(eq(followSuppression.targetType, "creator"), eq(followSuppression.targetId, orphan.id))).all(),
  ).toHaveLength(0);
});

test("creatorsNotOnWork excludes creators already on the work and caps at 50", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;

  const { rows, truncated } = creatorsNotOnWork(db, hellboy.id);
  expect(rows.map((r) => r.id)).not.toContain(mignola.id);
  expect(rows.map((r) => r.id)).toContain(brust.id);
  expect(truncated).toBe(false);

  for (let i = 0; i < 60; i++) db.insert(creator).values({ name: `Filler ${i}` }).run();
  const capped = creatorsNotOnWork(db, hellboy.id);
  expect(capped.rows).toHaveLength(50);
  expect(capped.truncated).toBe(true);
});

test("creatorsNotOnWork filters by name and escapes LIKE wildcards", () => {
  const db = createTestDb();
  seed(db);
  db.insert(creator).values({ name: "100% Cotton" }).run();
  const w = db.select().from(work).all()[0];
  expect(creatorsNotOnWork(db, w.id, "brust").rows.map((r) => r.name)).toEqual(["Steven Brust"]);
  expect(creatorsNotOnWork(db, w.id, "%").rows.map((r) => r.name)).toEqual(["100% Cotton"]);
});

test("addCreatorToWork reuses an existing creator by sameName rather than creating a second", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const jhereg = db.select().from(work).all().find((w) => w.title === "Jhereg")!;
  const before = db.select().from(creator).all().length;

  const id = addCreatorToWork(db, jhereg.id, "  mike   MIGNOLA  ", "illustrator");

  expect(id).toBe(mignola.id);
  expect(db.select().from(creator).all()).toHaveLength(before);
  const links = db.select().from(workCreator).all()
    .filter((l) => l.workId === jhereg.id && l.creatorId === mignola.id);
  expect(links.map((l) => l.role)).toEqual(["illustrator"]);
});

test("addCreatorToWork creates a creator that does not exist yet", () => {
  const db = createTestDb();
  seed(db);
  const jhereg = db.select().from(work).all().find((w) => w.title === "Jhereg")!;
  const id = addCreatorToWork(db, jhereg.id, "Brand New Person", "colorist");
  expect(db.select().from(creator).all().find((c) => c.id === id)?.name).toBe("Brand New Person");
});

test("addCreatorToWork is idempotent and rejects an empty name or unknown work", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;

  addCreatorToWork(db, hellboy.id, "Mike Mignola", "author");
  addCreatorToWork(db, hellboy.id, "Mike Mignola", "author");
  const links = db.select().from(workCreator).all()
    .filter((l) => l.workId === hellboy.id && l.creatorId === mignola.id);
  expect(links).toHaveLength(1);

  expect(() => addCreatorToWork(db, hellboy.id, "   ", "author")).toThrow(/name/i);
  expect(() => addCreatorToWork(db, 999999, "Someone", "author")).toThrow(/work not found/i);
});

test("the role vocabulary starts with author, the schema default", () => {
  expect(WORK_CREATOR_ROLES[0]).toBe("author");
});

test("removeCreatorFromWork removes one credit and leaves the creator and other credits", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  db.insert(workCreator).values({ workId: hellboy.id, creatorId: mignola.id, role: "colorist" }).run();

  removeCreatorFromWork(db, hellboy.id, mignola.id, "author");

  const left = db.select().from(workCreator).all().filter((l) => l.workId === hellboy.id);
  expect(left.map((l) => l.role)).toEqual(["colorist"]);
  expect(creatorDetail(db, mignola.id)).not.toBeNull();
});

test("removeCreatorFromWork 404s on a credit that does not exist", () => {
  const db = createTestDb();
  const { brust } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  // Brust is not credited on Hellboy at all.
  expect(() => removeCreatorFromWork(db, hellboy.id, brust.id, "author")).toThrow(/credit not found/i);
  // Nor with a role he does not hold on a work he is on.
  const jhereg = db.select().from(work).all().find((w) => w.title === "Jhereg")!;
  expect(() => removeCreatorFromWork(db, jhereg.id, brust.id, "colorist")).toThrow(/credit not found/i);
});

test("setWorkCreatorRole moves a credit to a new role", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;

  setWorkCreatorRole(db, hellboy.id, mignola.id, "author", "illustrator");

  const links = db.select().from(workCreator).all().filter((l) => l.workId === hellboy.id);
  expect(links.map((l) => l.role)).toEqual(["illustrator"]);
});

test("setWorkCreatorRole collapses onto an existing credit rather than colliding", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  db.insert(workCreator).values({ workId: hellboy.id, creatorId: mignola.id, role: "illustrator" }).run();

  // Mignola holds both author and illustrator; moving author → illustrator leaves ONE row.
  setWorkCreatorRole(db, hellboy.id, mignola.id, "author", "illustrator");

  const links = db.select().from(workCreator).all().filter((l) => l.workId === hellboy.id);
  expect(links.map((l) => l.role)).toEqual(["illustrator"]);
});

test("setWorkCreatorRole 404s when the credit being moved does not exist", () => {
  const db = createTestDb();
  const { brust } = seed(db);
  const hellboy = db.select().from(work).all().find((w) => w.title === "Hellboy")!;
  expect(() => setWorkCreatorRole(db, hellboy.id, brust.id, "author", "editor"))
    .toThrow(/credit not found/i);
});

test("creatorsOtherThan excludes the creator itself and counts works", () => {
  const db = createTestDb();
  const { mignola, brust } = seed(db);

  const { rows, truncated } = creatorsOtherThan(db, mignola.id);
  expect(rows.map((r) => r.id)).not.toContain(mignola.id);
  expect(rows.find((r) => r.id === brust.id)?.workCount).toBe(2);
  expect(truncated).toBe(false);
});

test("creatorsOtherThan orders by work count descending, then name", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  // Add a creator with 1 work whose name sorts early — proves DESC workCount, not alphabetical.
  const [abbott] = db.insert(creator).values({ name: "Abbott Early" }).returning().all();
  const [w] = db.insert(work).values({ title: "Test Work" }).returning().all();
  db.insert(workCreator).values({ workId: w.id, creatorId: abbott.id }).run();

  const rows = creatorsOtherThan(db, mignola.id).rows;
  // Brust has 2 works, Abbott has 1, Zed Nobody has 0.
  // DESC workCount: [Brust(2), Abbott(1), Nobody(0)]
  // Alphabetical would be: [Abbott, Brust, Nobody]
  // The two differ, so a passing assertion proves DESC ordering.
  expect(rows.map((r) => r.name)).toEqual(["Steven Brust", "Abbott Early", "Zed Nobody"]);
});

test("creatorsOtherThan filters by name and escapes LIKE wildcards", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  db.insert(creator).values({ name: "100% Cotton" }).run();
  expect(creatorsOtherThan(db, mignola.id, "brust").rows.map((r) => r.name)).toEqual(["Steven Brust"]);
  expect(creatorsOtherThan(db, mignola.id, "%").rows.map((r) => r.name)).toEqual(["100% Cotton"]);
});

test("creatorsOtherThan caps at 50 and reports truncation", () => {
  const db = createTestDb();
  const { mignola } = seed(db);
  for (let i = 0; i < 60; i++) db.insert(creator).values({ name: `Filler ${i}` }).run();
  const capped = creatorsOtherThan(db, mignola.id);
  expect(capped.rows).toHaveLength(50);
  expect(capped.truncated).toBe(true);
});
