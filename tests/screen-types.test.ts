import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { libraryEntry, series, seriesWork, work } from "../app/db/schema";
import { findDuplicateWorkGroups, mergeWorks } from "../app/lib/catalog.server";
import { displayCover } from "../app/lib/covers.server";
import { isWatching, type MediaType } from "../app/lib/media";
import { createSeries } from "../app/lib/series.server";
import { seriesFamilies } from "../app/lib/series-type.server";
import { statusWord } from "../app/lib/status-label";

type TestDb = ReturnType<typeof createTestDb>;
const add = (db: TestDb, title: string, mediaType: MediaType, more: Partial<typeof work.$inferInsert> = {}) =>
  db.insert(work).values({ title, mediaType, ...more }).returning().get().id;
const entry = (db: TestDb, workId: number, more: Partial<typeof libraryEntry.$inferInsert> = {}) =>
  db.insert(libraryEntry).values({ workId, ...more }).run();

test("films and shows are watched, everything else is not", () => {
  expect((["book", "graphic_novel", "movie", "tv", "podcast"] as const).filter(isWatching)).toEqual(["movie", "tv"]);
  expect(statusWord("want_to_read", "movie")).toBe("want to watch");
  expect(statusWord("in_progress", "tv", "title")).toBe("Watching");
  expect(statusWord("read", "tv", "title")).toBe("Watched");
  expect(statusWord("read", "book", "title")).toBe("Read");
  expect(statusWord("in_progress", "book", "title")).toBe("In progress");
  expect(statusWord(null, "tv")).toBe("not watched");
  expect(statusWord(null, "book")).toBe("not read");
});

test("films and shows share series by name, and never with books", () => {
  const db = createTestDb();
  const book = createSeries(db, { name: "Harbor Lights", mediaType: "book" });
  const show = createSeries(db, { name: "The Harbor Lights", mediaType: "tv" });
  expect(show.created).toBe(true);
  expect(createSeries(db, { name: "Harbor Lights", mediaType: "movie" })).toEqual({ seriesId: show.seriesId, created: false });
  expect(show.seriesId).not.toBe(book.seriesId);
});

test("a series of films and seasons is one you watch, unless it holds a book or a podcast", () => {
  const db = createTestDb();
  const made = (name: string, types: MediaType[]) => {
    const { id } = db.insert(series).values({ name, mediaType: "movie" }).returning().get();
    for (const t of types) db.insert(seriesWork).values({ seriesId: id, workId: add(db, `${name} ${t}`, t) }).run();
    return id;
  };
  const ids = { screen: made("Screen", ["movie", "tv"]), withBook: made("With book", ["movie", "book"]), withPodcast: made("With podcast", ["tv", "podcast"]) };
  const family = (id: number) => seriesFamilies(db).find((s) => s.id === id)!.family;
  expect(family(ids.screen)).toBe("watching");
  expect(family(ids.withBook)).toBe("reading");
  expect(family(ids.withPodcast)).toBe("mixed");
});

test("seasons of a show aren't possible duplicates of each other, nor are films that share a name but not a year", () => {
  const db = createTestDb();
  add(db, "Harbor Lights: Season 1", "tv");
  add(db, "Harbor Lights: Season 2", "tv");
  add(db, "Night Ferry", "movie", { firstPublicationYear: 1961 });
  add(db, "Night Ferry", "movie", { firstPublicationYear: 2021 });
  add(db, "Night Ferry", "book");
  expect(findDuplicateWorkGroups(db)).toEqual([]);
  add(db, "The Night Ferry", "movie", { firstPublicationYear: 2021 });
  expect(findDuplicateWorkGroups(db).map((g) => g.works.length)).toEqual([2]);
});

test("the poster shows until the user gives a cover", () => {
  const db = createTestDb();
  const id = add(db, "Night Ferry", "movie", { posterUrl: "https://img.example/p.jpg" });
  expect(displayCover(db, id)).toBe("https://img.example/p.jpg");
  db.update(work).set({ coverUrl: "https://img.example/mine.jpg", coverSource: "link" }).where(eq(work.id, id)).run();
  expect(displayCover(db, id)).toBe("https://img.example/mine.jpg");
});

test("merging keeps the poster, the episode count and the bookmark", () => {
  const db = createTestDb();
  const kept = add(db, "Harbor Lights S1", "tv");
  const dropped = add(db, "Harbor Lights: Season 1", "tv", { posterUrl: "https://img.example/p.jpg", episodeCount: 9, episodeCountOwn: true });
  entry(db, kept, { status: "want_to_read" });
  entry(db, dropped, { status: "in_progress", lastEpisode: 4 });
  mergeWorks(db, kept, dropped);
  expect(db.select().from(work).get()).toMatchObject({ id: kept, posterUrl: "https://img.example/p.jpg", episodeCount: 9, episodeCountOwn: true });
  expect(db.select().from(libraryEntry).get()).toMatchObject({ status: "in_progress", lastEpisode: 4 });
});
