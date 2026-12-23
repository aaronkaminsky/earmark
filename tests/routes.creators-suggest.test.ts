import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeAll, expect, test, vi } from "vitest";
import { getDb } from "../app/db/client.server";
import { creator, follow, release, series } from "../app/db/schema";
import { ingestCandidate } from "../app/lib/catalog.server";
import { SUGGEST_AUTHOR } from "../app/providers/fixture.server";
import * as providers from "../app/providers/index.server";
import { ProviderUnavailableError } from "../app/providers/http.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authed(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: (await createSessionCookie("pw"))! } });
}
const route = () => import("../app/routes/_app.creators_.$id");
const load = async (id: number, query = "") =>
  (await route()).loader({ request: await authed(`http://x/creators/${id}${query}`), params: { id: String(id) } } as any);
const post = async (id: number, fields: [string, string][]) =>
  (await route()).action({ request: await authed(`http://x/creators/${id}`, { method: "POST", body: new URLSearchParams(fields) }), params: { id: String(id) } } as any) as any;

let id = 0;
let one = 0;
test("the page counts books with no series and looks them up only when asked", async () => {
  const db = getDb();
  one = ingestCandidate(db, { provider: "t", externalId: "sg1", title: "Suggest One", authors: [SUGGEST_AUTHOR], isbns: ["9780000000400"] }).workId;
  id = db.select().from(creator).where(eq(creator.name, SUGGEST_AUTHOR)).get()!.id;
  expect((await load(id)).suggest).toEqual({ unplaced: 1, asked: false, error: null, rows: [] });
  expect((await load(id, "?suggest=1")).suggest).toEqual({ unplaced: 1, asked: true, error: null, rows: [
    { workId: one, title: "Suggest One", options: [{ id: "9009", name: "Suggest Saga", position: 1, isNew: true }] }] });
});

test("adding from the backlist goes on to the suggestions", async () => {
  const db = getDb();
  const f = db.insert(follow).values({ targetType: "creator", targetId: id }).returning().get();
  const add = (title: string) => db.insert(release).values({ followId: f.id, title, provider: "stub", providerRef: title, matchKey: title, state: "seen",
    rawData: JSON.stringify({ provider: "stub", externalId: title, title, authors: [SUGGEST_AUTHOR], isbns: [] }) }).returning().get().id;
  const [a, b, c] = [add("A"), add("B"), add("C")];
  const to = async (fields: [string, string][]) => (await post(id, fields)).headers.get("Location");
  expect(await to([["intent", "add_selected"], ["releaseId", String(a)]])).toBe(`/creators/${id}?suggest=1`);
  expect(await to([["intent", "add_backlist"], ["releaseId", String(b)], ["status", "read"]])).toBe(`/creators/${id}?suggest=1`);
  expect(await to([["intent", "dismiss_candidates"], ["releaseId", String(c)]])).toBe(`/creators/${id}`);
});

test("a Hardcover failure shows a message instead of breaking the page, and linking says so too", async () => {
  const source = { ...providers.getSeriesSource(getDb())!, seriesByIsbn: async () => { throw new ProviderUnavailableError("hardcover", 1, "down"); } };
  const spy = vi.spyOn(providers, "getSeriesSource").mockReturnValue(source);
  const message = "Hardcover is unavailable right now. Try again later.";
  expect((await load(id, "?suggest=1")).suggest).toEqual({ unplaced: 1, asked: true, error: message, rows: [] });
  const res = await post(id, [["intent", "link_suggested"], ["workId", String(one)], [`series-${one}`, "9009"]]);
  expect(res.init.status).toBe(502);
  expect(res.data.suggestError).toBe(message);
  spy.mockReturnValue(null);
  expect((await load(id, "?suggest=1")).suggest).toBeNull();
  spy.mockRestore();
});

test("link_suggested links the ticked books and refuses a series that wasn't offered", async () => {
  const bad = await post(id, [["intent", "link_suggested"], ["workId", String(one)], [`series-${one}`, "5"]]).catch((e: Response) => e);
  expect(bad.status).toBe(400);
  const res = await post(id, [["intent", "link_suggested"], ["workId", String(one)], [`series-${one}`, "9009"]]);
  expect(res.headers.get("Location")).toBe(`/creators/${id}?suggest=1`);
  expect(getDb().select().from(series).all().map((s) => s.name)).toEqual(["Suggest Saga"]);
  expect((await load(id, "?suggest=1")).suggest).toEqual({ unplaced: 0, asked: true, error: null, rows: [] });
});
