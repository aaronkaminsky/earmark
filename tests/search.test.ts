import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { edition } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { searchLibrary } from "../app/lib/search.server";

function seed(db: ReturnType<typeof createTestDb>) {
  const a = ingestCandidate(db, {
    provider: "t", externalId: "W1", title: "The Incrementalists",
    authors: ["Steven Brust"], isbns: [], seriesName: "Incrementalists", seriesPosition: 1,
  });
  const b = ingestCandidate(db, {
    provider: "t", externalId: "W2", title: "Dune", authors: ["Frank Herbert"], isbns: [],
  });
  upsertLibraryEntry(db, a.workId, { status: "read", notes: "loved the vegas setting" });
  upsertLibraryEntry(db, b.workId, { status: "abandoned" });
  return { a, b };
}

test("no query returns all entries; filters work", () => {
  const db = createTestDb();
  seed(db);
  expect(searchLibrary(db, {})).toHaveLength(2);
  expect(searchLibrary(db, { status: "abandoned" })).toHaveLength(1);
});

test("excluded items are still shown by default and filterable by status", () => {
  const db = createTestDb();
  seed(db);
  const { workId } = ingestCandidate(db, {
    provider: "t", externalId: "W3", title: "Checked Out By Someone Else", authors: [], isbns: [],
  });
  upsertLibraryEntry(db, workId, { status: "excluded" });

  expect(searchLibrary(db, {})).toHaveLength(3);
  const excluded = searchLibrary(db, { status: "excluded" });
  expect(excluded).toHaveLength(1);
  expect(excluded[0].title).toBe("Checked Out By Someone Else");
});

test("matches by title, author, series, and notes", () => {
  const db = createTestDb();
  seed(db);
  expect(searchLibrary(db, { q: "incrementalists" })).toHaveLength(1);
  expect(searchLibrary(db, { q: "brust" })[0].title).toBe("The Incrementalists");
  expect(searchLibrary(db, { q: "vegas" })[0].title).toBe("The Incrementalists");
  expect(searchLibrary(db, { q: "zzzznope" })).toHaveLength(0);
});

test("sorts by title", () => {
  const db = createTestDb();
  seed(db);
  const rows = searchLibrary(db, { sort: "title", dir: "asc" });
  expect(rows.map((r) => r.title)).toEqual(["Dune", "The Incrementalists"]);
});

test("hostile FTS input does not throw", () => {
  const db = createTestDb();
  seed(db);
  expect(() => searchLibrary(db, { q: 'dune" OR 1 -' })).not.toThrow();
});

test("unknown sort/dir values fall back to defaults, no throw", () => {
  const db = createTestDb();
  seed(db);
  expect(() => searchLibrary(db, { sort: "foo" as never, dir: "bar" as never })).not.toThrow();
  expect(searchLibrary(db, { sort: "foo" as never })).toHaveLength(2);
});

test("includes coverUrl from the work's edition when present", () => {
  const db = createTestDb();
  const a = ingestCandidate(db, {
    provider: "t", externalId: "CV1", title: "Covered Book", authors: [],
    isbns: ["9780000000001"], coverUrl: "https://covers.example/cv1.jpg",
  });
  const b = ingestCandidate(db, {
    provider: "t", externalId: "CV2", title: "Coverless Book", authors: [], isbns: [],
  });
  upsertLibraryEntry(db, a.workId, { status: "read" });
  upsertLibraryEntry(db, b.workId, { status: "read" });

  const rows = searchLibrary(db, {});
  const covered = rows.find((r) => r.title === "Covered Book")!;
  const coverless = rows.find((r) => r.title === "Coverless Book")!;
  expect(covered.coverUrl).toBe("https://covers.example/cv1.jpg");
  expect(coverless.coverUrl).toBeNull();
});

test("coverUrl matches the work's first edition, same as the work-detail page", () => {
  const db = createTestDb();
  const a = ingestCandidate(db, {
    provider: "t", externalId: "MULTI1", title: "Multi-Edition Book", authors: [], isbns: [],
  });
  db.insert(edition).values({ workId: a.workId, coverUrl: "https://covers.example/z-first.jpg" }).run();
  db.insert(edition).values({ workId: a.workId, coverUrl: "https://covers.example/a-second.jpg" }).run();
  upsertLibraryEntry(db, a.workId, { status: "read" });

  const rows = searchLibrary(db, {});
  expect(rows.find((r) => r.title === "Multi-Edition Book")!.coverUrl).toBe(
    "https://covers.example/z-first.jpg",
  );
});

test("authors is a list of individual names, not a comma-joined string, even when a name itself contains a comma", () => {
  const db = createTestDb();
  const a = ingestCandidate(db, {
    provider: "t", externalId: "MULTI-AUTH", title: "Multi Author Book",
    authors: ["Frank Herbert", "A, B"], isbns: [],
  });
  const b = ingestCandidate(db, {
    provider: "t", externalId: "NO-AUTH", title: "No Author Book", authors: [], isbns: [],
  });
  upsertLibraryEntry(db, a.workId, { status: "read" });
  upsertLibraryEntry(db, b.workId, { status: "read" });

  const rows = searchLibrary(db, {});
  expect(rows.find((r) => r.title === "Multi Author Book")!.authors).toEqual(["Frank Herbert", "A, B"]);
  expect(rows.find((r) => r.title === "No Author Book")!.authors).toEqual([]);
});

test("library search matches names only, never the entity_type column", () => {
  const db = createTestDb();
  const add = (externalId: string, title: string, authors: string[], seriesName?: string) => {
    const r = ingestCandidate(db, { provider: "t", externalId, title, authors, isbns: [], seriesName, seriesPosition: seriesName ? 1 : undefined });
    upsertLibraryEntry(db, r.workId, { status: "read" });
  };
  add("E1", "Plain Book", ["Some Person"], "Saga Name");
  add("E2", "Series X", []);
  add("E3", "Creator Y", []);
  expect(searchLibrary(db, { q: "series" }).map((r) => r.title)).toEqual(["Series X"]);
  expect(searchLibrary(db, { q: "creator" }).map((r) => r.title)).toEqual(["Creator Y"]);
  expect(() => searchLibrary(db, { q: '"' })).not.toThrow();
});

test("the priority filter returns only books with that priority; none means no priority", () => {
  const db = createTestDb();
  const { a, b } = seed(db);
  upsertLibraryEntry(db, a.workId, { priority: "snoozed" });
  expect(searchLibrary(db, { priority: "snoozed" }).map((r) => r.workId)).toEqual([a.workId]);
  expect(searchLibrary(db, { priority: "none" }).map((r) => r.workId)).toEqual([b.workId]);
  expect(searchLibrary(db, {}).find((r) => r.workId === a.workId)?.priority).toBe("snoozed");
});
