import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { ingestCandidate } from "../app/lib/catalog.server";
import { quickSearch } from "../app/lib/search.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 4);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

function seed(db: ReturnType<typeof createTestDb>) {
  ingestCandidate(db, {
    provider: "t", externalId: "Q1", title: "Dune Messiah", authors: ["Frank Herbert"], isbns: [],
    seriesName: "Dune Chronicles", seriesPosition: 2,
  });
  ingestCandidate(db, { provider: "t", externalId: "Q2", title: "Unrelated", authors: ["Dunham, Example"], isbns: [] });
  for (let i = 1; i <= 8; i++) {
    ingestCandidate(db, { provider: "t", externalId: `L${i}`, title: `Limit ${i}`, authors: [], isbns: [] });
  }
}

test("prefix matches books, series and creators by name", () => {
  const db = createTestDb();
  seed(db);
  const r = quickSearch(db, "dun");
  expect(r.works.map((w) => w.title)).toContain("Dune Messiah");
  expect(r.works.find((w) => w.title === "Dune Messiah")!.authors).toBe("Frank Herbert");
  expect(r.series.map((s) => s.name)).toContain("Dune Chronicles");
  expect(r.creators.map((c) => c.name)).toContain("Dunham, Example");
  expect(r.works.map((w) => w.title)).not.toContain("Unrelated");
});

test("every token must match", () => {
  const db = createTestDb();
  seed(db);
  expect(quickSearch(db, "dune mess").works.map((w) => w.title)).toEqual(["Dune Messiah"]);
  expect(quickSearch(db, "dune zzz").works).toEqual([]);
});

test("a work without creators has empty authors", () => {
  const db = createTestDb();
  seed(db);
  expect(quickSearch(db, "limit 1").works[0].authors).toBe("");
});

test("results are limited per type", () => {
  const db = createTestDb();
  seed(db);
  expect(quickSearch(db, "limit", 6).works).toHaveLength(6);
  expect(quickSearch(db, "limit", 20).works).toHaveLength(8);
});

test("a one-character query returns empty lists", () => {
  const db = createTestDb();
  seed(db);
  expect(quickSearch(db, "d")).toEqual({ works: [], series: [], creators: [] });
  expect(quickSearch(db, "du").works.length).toBeGreaterThan(0);
});

test.each(['"', 'du"ne', "du*", "-dune", "dune:", "(dune", "AND", "NEAR("])("FTS syntax in %s neither throws nor 500s", (q) => {
  const db = createTestDb();
  seed(db);
  expect(() => quickSearch(db, q)).not.toThrow();
});

test("punctuation inside a query is stripped, not treated as syntax", () => {
  const db = createTestDb();
  seed(db);
  expect(quickSearch(db, 'du"ne').works.map((w) => w.title)).toContain("Dune Messiah");
});

test("prefixes match names only, never the entity_type column", () => {
  const db = createTestDb();
  seed(db);
  ingestCandidate(db, {
    provider: "t", externalId: "N1", title: "Wolf Hall", authors: ["Crichton, Michael"], isbns: [],
    seriesName: "Seasons", seriesPosition: 1,
  });
  const se = quickSearch(db, "se").series.map((s) => s.name);
  expect(se).toContain("Seasons");
  expect(se).not.toContain("Dune Chronicles");
  const cr = quickSearch(db, "cr").creators.map((c) => c.name);
  expect(cr).toContain("Crichton, Michael");
  expect(cr).not.toContain("Frank Herbert");
  const wo = quickSearch(db, "wo").works.map((w) => w.title);
  expect(wo).toContain("Wolf Hall");
  expect(wo).not.toContain("Dune Messiah");
  expect(quickSearch(db, "dune wo").works).toEqual([]);
  expect(quickSearch(db, "wolf wo").works.map((w) => w.title)).toEqual(["Wolf Hall"]);
});

test("the length gate applies after stripping", () => {
  const db = createTestDb();
  seed(db);
  expect(quickSearch(db, "d!")).toEqual({ works: [], series: [], creators: [] });
  expect(quickSearch(db, "du!").works.length).toBeGreaterThan(0);
});

async function authedRequest(url: string) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  return new Request(url, { headers: { Cookie: (await createSessionCookie("pw"))! } });
}

test("the /search route requires a session and returns results", async () => {
  const { getDb } = await import("../app/db/client.server");
  seed(getDb());
  const { loader } = await import("../app/routes/search");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/search?q=dun") });
  expect(data.series.map((s: any) => s.name)).toContain("Dune Chronicles");

  const thrown = await (loader as any)({ request: new Request("http://x/search?q=dun") }).then(() => null, (e: unknown) => e);
  expect(thrown).toBeInstanceOf(Response);
  expect((thrown as Response).status).not.toBe(200);
});

test("hyphens and periods split tokens like the index does", () => {
  const db = createTestDb();
  ingestCandidate(db, { provider: "t", externalId: "H1", title: "Spider-Man Returns", authors: ["J.R.R. Tolkien"], isbns: [] });
  expect(quickSearch(db, "spider-man").works.map((w) => w.title)).toEqual(["Spider-Man Returns"]);
  expect(quickSearch(db, "spider man").works.map((w) => w.title)).toEqual(["Spider-Man Returns"]);
  expect(quickSearch(db, "j.r.r").creators.map((c) => c.name)).toEqual(["J.R.R. Tolkien"]);
  expect(quickSearch(db, "tolk").creators.map((c) => c.name)).toEqual(["J.R.R. Tolkien"]);
});

test("the length gate counts only letters and numbers", () => {
  const db = createTestDb();
  seed(db);
  expect(quickSearch(db, "d'")).toEqual({ works: [], series: [], creators: [] });
});

// Last in the file: it breaks the shared database's search index.
test("the /search route reports a failed search instead of throwing", async () => {
  const { getDb } = await import("../app/db/client.server");
  getDb().$client.exec("DROP TABLE search_index");
  const { loader } = await import("../app/routes/search");
  const data: any = await (loader as any)({ request: await authedRequest("http://x/search?q=dun") });
  expect(data).toEqual({ works: [], series: [], creators: [], elsewhere: null, failed: true });
});
