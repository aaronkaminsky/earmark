import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { externalId, libraryEntry, series, seriesWork, work } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { undo, undoSummary } from "../app/lib/undo.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function request(url: string, body?: Record<string, string>) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { headers: { Cookie: cookie }, ...(body ? { method: "POST", body: new URLSearchParams(body) } : {}) });
}
async function act(id: number, fields: Record<string, string>): Promise<Response> {
  const { action } = await import("../app/routes/_app.series_.$id");
  return (action as any)({ request: await request(`http://x/series/${id}`, fields), params: { id: String(id) } });
}
async function load(id: number): Promise<any> {
  const { loader } = await import("../app/routes/_app.series_.$id");
  return (loader as any)({ request: await request(`http://x/series/${id}`), params: { id: String(id) } });
}
const refused = (p: Promise<Response>) => p.then(() => null, (e) => (e as Response).status);

/** A series matched to the fixture's Compare Saga, with two copies of one of its books: one linked to it, one under its title. */
function twoCopies(name: string, entry: { bookId: string; title: string; position: number }) {
  const db = getDb();
  const add = (title: string, position: number) => ingestCandidate(db, {
    provider: "t", externalId: `${name}-${title}`, title, authors: ["Compare Testauthor"], isbns: [], seriesName: name, seriesPosition: position,
  }).workId;
  const [a, b] = [add(`${name} Deluxe`, entry.position), add(entry.title, entry.position)];
  db.insert(externalId).values({ entityType: "work", entityId: a, provider: "hardcover", value: entry.bookId }).run();
  const id = db.select().from(series).all().find((s) => s.name === name)!.id;
  db.update(series).set({ hardcoverStatus: "manual", hardcoverSeriesId: 9002, hardcoverName: "Compare Saga", hardcoverSlug: "compare-saga" })
    .where(eq(series.id, id)).run();
  return { db, id, a, b };
}

test("a series page sends a merge preview for two copies of one entry, and none once they are merged", async () => {
  const { db, id, a, b } = twoCopies("Copies Shown", { bookId: "HC-CMP-2", title: "Compare Rising", position: 2 });
  upsertLibraryEntry(db, b, { status: "read", rating: 4 });
  await act(id, { intent: "compare_load" });
  const before = await load(id);
  const rows = before.compare.groups.flatMap((g: any) => g.rows);
  expect(rows.filter((r: any) => r.kind === "duplicate")).toHaveLength(1);
  expect(before.merges.map((m: any) => [m.current.id, m.other.id].sort())).toEqual([[a, b].sort()]);

  const res = await act(id, { intent: "merge_copies", keepId: String(a), otherId: String(b) });
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(db.select().from(work).where(eq(work.id, b)).get()).toBeUndefined();
  expect(db.select().from(libraryEntry).where(eq(libraryEntry.workId, a)).get()).toMatchObject({ status: "read", rating: 4 });
  const after = await load(id);
  expect(after.compare.groups.flatMap((g: any) => g.rows).filter((r: any) => r.kind === "duplicate")).toHaveLength(0);
  expect(after.merges).toEqual([]);

  // Undo brings the copy back and returns to this series, where the merge was made.
  const { latest } = undoSummary(db);
  expect(latest!.label).toContain("Compare Rising");
  expect(undo(db, latest!.id).path).toBe(`/series/${id}`);
  expect(db.select().from(seriesWork).where(eq(seriesWork.seriesId, id)).all()).toHaveLength(2);
});

test("merge_copies refuses one book twice, a bad id, and a book from outside the series", async () => {
  const { db, id, a, b } = twoCopies("Copies Refused", { bookId: "HC-CMP-3", title: "Compare Fall", position: 3 });
  const { workId: stranger } = ingestCandidate(db, { provider: "t", externalId: "stranger", title: "Harbor Lights", authors: ["Ada Quill"], isbns: [] });
  const count = () => db.select().from(work).all().length;
  const before = count();
  const merge = (keepId: string, otherId: string) => refused(act(id, { intent: "merge_copies", keepId, otherId }));
  expect(await merge(String(a), String(a))).toBe(400);
  expect(await merge(String(a), "x")).toBe(400);
  expect(await merge(String(a), String(stranger))).toBe(400);
  expect(await merge(String(stranger), String(b))).toBe(400);
  expect(count()).toBe(before);
  expect(await merge(String(a), String(b))).toBeNull();
  expect(count()).toBe(before - 1);
});
