import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Db } from "../app/db/client.server";
import { consumptionEvent, importItem, libraryEntry, work } from "../app/db/schema";
import { addBookByHand } from "../app/lib/catalog.server";
import { createBatchFromPhoto, scanBatch, settleScanItem } from "../app/lib/scan.server";
import type { WorkCandidate } from "../app/providers/types";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});
beforeEach(() => { process.env.SCANS_DIR = mkdtempSync(join(tmpdir(), "scans-")); });

const found: WorkCandidate = { provider: "openlibrary", externalId: "OL-FOUND", title: "The Glass Orchard", authors: ["Ida Venn"], isbns: [] };

async function missed(title = "Glas Orchrd", authors = ["Venn"], status: "unresolved" | "skipped" = "unresolved") {
  const { getDb } = await import("../app/db/client.server");
  const db = getDb();
  const { batchId } = createBatchFromPhoto(db, [{ title, authors }], { bytes: Buffer.from([0xff, 0xd8]), width: 10, height: 10 });
  db.update(importItem).set({ status }).where(eq(importItem.batchId, batchId)).run();
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  return { db, batchId, itemId: item.id };
}
const shelve = (db: Db, title: string, authors: string[], status: "read" | "want_to_read" = "want_to_read") =>
  addBookByHand(db, { title, authors, year: null, isbn: null, status, seriesId: null, position: null }).workId;
const itemOf = (db: Db, id: number) => db.select().from(importItem).where(eq(importItem.id, id)).get()!;
const statusOf = (db: Db, workId: number) => db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).get()?.status;
const eventsOf = (db: Db, workId: number) => db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, workId)).all().length;
const count = (db: Db) => db.select().from(work).all().length;

async function authed(url: string, form?: Record<string, string>) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const headers = { Cookie: (await createSessionCookie("pw"))! };
  if (!form) return new Request(url, { headers });
  const body = new FormData();
  for (const [k, v] of Object.entries(form)) body.set(k, v);
  return new Request(url, { method: "POST", headers, body });
}
async function post(batchId: number, form: Record<string, string>) {
  const { action } = await import("../app/routes/_app.scan_.$batchId");
  return (action as any)({ request: await authed(`http://x/scan/${batchId}`, form), params: { batchId: String(batchId) } });
}
async function search(query: string) {
  const { loader } = await import("../app/routes/scan.search");
  return (loader as any)({ request: await authed(`http://x/scan/search?${query}`), params: {} });
}

test("picking a found book adds it with the chosen status and settles the row under its real title", async () => {
  const { db, batchId, itemId } = await missed();
  const r = settleScanItem(db, batchId, itemId, { candidate: found }, "in_progress");
  expect(r.added).toBe(true);
  expect(statusOf(db, r.workId)).toBe("in_progress");
  const [row] = scanBatch(db, batchId)!.items;
  expect(row).toMatchObject({ status: "resolved", workId: r.workId });
  expect(row.candidates[0].title).toBe("The Glass Orchard");
});

test("picking a book you own links the row and changes nothing about your copy", async () => {
  const { db, batchId, itemId } = await missed();
  const workId = shelve(db, "Owned Orchard", ["Ida Venn"]);
  const events = eventsOf(db, workId);
  const works = count(db);
  const r = settleScanItem(db, batchId, itemId, { candidate: { ...found, externalId: "OL-OWN", title: "Owned Orchard" } }, "read");
  expect(r).toEqual({ workId, added: false, title: "Owned Orchard" });
  expect(statusOf(db, workId)).toBe("want_to_read");
  expect(eventsOf(db, workId)).toBe(events);
  expect(count(db)).toBe(works);
  expect(itemOf(db, itemId)).toMatchObject({ status: "resolved", workId });
});

test("adding by hand uses the corrected title and authors, and records one read", async () => {
  const { db, batchId, itemId } = await missed();
  const r = settleScanItem(db, batchId, itemId, { title: "Handmade Orchard", authors: ["Ida Venn", "Bo Lund"] }, "read");
  expect(r).toMatchObject({ added: true, title: "Handmade Orchard" });
  expect(statusOf(db, r.workId)).toBe("read");
  expect(eventsOf(db, r.workId)).toBe(1);
  expect(scanBatch(db, batchId)!.items[0]).toMatchObject({ status: "resolved", workId: r.workId, candidates: [{ title: "Handmade Orchard", authors: ["Ida Venn", "Bo Lund"] }] });
});

test("adding by hand a book you already own links to it instead of making a second copy", async () => {
  const { db, batchId, itemId } = await missed();
  const workId = shelve(db, "Twice Orchard", ["Ida Venn"]);
  const works = count(db);
  expect(settleScanItem(db, batchId, itemId, { title: "twice orchard", authors: ["Ida Venn"] }, "read")).toMatchObject({ workId, added: false });
  expect(count(db)).toBe(works);
});

test("a film with the same title and name is not taken for the book", async () => {
  const { db, batchId, itemId } = await missed();
  const film = shelve(db, "Filmed Orchard", ["Ida Venn"]);
  db.update(work).set({ mediaType: "movie" }).where(eq(work.id, film)).run();
  const r = settleScanItem(db, batchId, itemId, { title: "Filmed Orchard", authors: ["Ida Venn"] }, "read");
  expect(r.added).toBe(true);
  expect(r.workId).not.toBe(film);
});

test("sending the same choice twice adds one book and one read", async () => {
  const { db, batchId, itemId } = await missed();
  const pick = { title: "Doubletap Orchard", authors: ["Ida Venn"] };
  const first = settleScanItem(db, batchId, itemId, pick, "read");
  const works = count(db);
  expect(settleScanItem(db, batchId, itemId, { title: "Something Else", authors: [] }, "read").workId).toBe(first.workId);
  expect(count(db)).toBe(works);
  expect(eventsOf(db, first.workId)).toBe(1);
});

test("the page's action settles a set-aside row, and refuses another scan's row, a bad status and an empty title", async () => {
  const { db, batchId, itemId } = await missed("Aside", [], "skipped");
  const other = await missed("Elsewhere", []);
  const works = count(db);
  expect(await post(batchId, { intent: "settle", itemId: String(other.itemId), title: "X", authors: "", status: "read" })).toHaveProperty("error");
  expect(await post(batchId, { intent: "settle", itemId: String(itemId), title: "X", authors: "", status: "nope" })).toHaveProperty("error");
  expect(await post(batchId, { intent: "settle", itemId: String(itemId), title: "  ", authors: "", status: "read" })).toEqual({ error: "Enter a title." });
  expect(await post(batchId, { intent: "settle", itemId: String(itemId), candidate: "{}", status: "read" })).toHaveProperty("error");
  expect(count(db)).toBe(works);
  expect(itemOf(db, itemId).status).toBe("skipped");

  const ok = await post(batchId, { intent: "settle", itemId: String(itemId), title: "Aside Orchard", authors: "Ida Venn, Bo Lund", status: "read" });
  expect(ok.settled).toMatchObject({ added: true, title: "Aside Orchard" });
  expect(itemOf(db, itemId)).toMatchObject({ status: "resolved", workId: ok.settled.workId });
});

test("the row's search offers your own copy first, then what the sources have", async () => {
  const { db } = await missed();
  const workId = shelve(db, "Dune Orchard", ["Frank Herbert"]);
  const r = await search("q=Dune+Orchard&author=Frank+Herbert");
  expect(r.candidates[0]).toMatchObject({ title: "Dune Orchard", existing: { workId, status: "want_to_read" } });
  expect(r.candidates.find((c: any) => c.title === "Dune Messiah")).toMatchObject({ provider: "fixture", existing: null });
});

test("the row's search shows a book once when a source also has your copy, and needs a login", async () => {
  const { db } = await missed();
  const workId = shelve(db, "Children of Dune", ["Frank Herbert"]);
  const r = await search("q=Children+of+Dune&author=Frank+Herbert");
  expect(r.candidates.filter((c: any) => c.existing?.workId === workId)).toHaveLength(1);
  expect((await search("q=")).candidates).toEqual([]);
  const { loader } = await import("../app/routes/scan.search");
  await expect((loader as any)({ request: new Request("http://x/scan/search?q=dune"), params: {} })).rejects.toMatchObject({ status: 302 });
});

test("with several authors, the sources are asked about the first", async () => {
  const r = await search("q=Unheard+Of&author=Frank+Herbert,+Bo+Lund");
  expect(r.candidates.map((c: any) => c.title)).toContain("Dune Messiah");
});
