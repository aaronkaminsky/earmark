import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { series, seriesWork, work } from "../app/db/schema";
import { upsertLibraryEntry } from "../app/lib/catalog.server";
import { setSeriesFollowStatus } from "../app/lib/follows.server";
import { listAllSeries } from "../app/lib/series.server";
import type { LibraryStatus } from "../app/lib/import.server";

/** A series holding one work per given status; `null` means no library entry at all. */
function seedSeries(
  db: ReturnType<typeof createTestDb>,
  name: string,
  statuses: (LibraryStatus | null)[],
) {
  const [s] = db.insert(series).values({ name }).returning().all();
  for (const [i, status] of statuses.entries()) {
    const [w] = db.insert(work).values({ title: `${name} ${i}` }).returning().all();
    db.insert(seriesWork).values({ seriesId: s.id, workId: w.id, position: i + 1 }).run();
    if (status) upsertLibraryEntry(db, w.id, { status });
  }
  return s.id;
}

function unreadFor(db: ReturnType<typeof createTestDb>, name: string) {
  return listAllSeries(db).find((r) => r.name === name)!.unreadCount;
}

test("unreadCount counts books that are not finished", () => {
  const db = createTestDb();
  // Deliberately wider than seriesProgress's nextUnreadWorkId, which ignores in_progress:
  // this answers "how much of this series is left", so a book being read still counts.
  seedSeries(db, "Mixed", ["read", "want_to_read", "in_progress", null]);

  expect(unreadFor(db, "Mixed")).toBe(3);
});

test("unreadCount ignores abandoned and excluded books", () => {
  const db = createTestDb();
  // Neither is going to be read, so neither should keep a series lit up for ever.
  seedSeries(db, "Given Up", ["read", "abandoned", "excluded"]);

  expect(unreadFor(db, "Given Up")).toBe(0);
});

test("unreadCount is zero for a fully read series", () => {
  const db = createTestDb();
  seedSeries(db, "Finished", ["read", "read"]);

  expect(unreadFor(db, "Finished")).toBe(0);
});

test("unreadCount is zero for a series with no works, not null", () => {
  const db = createTestDb();
  db.insert(series).values({ name: "Empty" }).returning().all();

  // A LEFT JOIN with no matching rows must count 0 rather than yielding null, or the badge
  // would have to defend against it in the component.
  expect(unreadFor(db, "Empty")).toBe(0);
});

test("unreadCount is per series and does not bleed between them", () => {
  const db = createTestDb();
  seedSeries(db, "Alpha", ["want_to_read", "want_to_read"]);
  seedSeries(db, "Beta", ["read"]);

  expect(unreadFor(db, "Alpha")).toBe(2);
  expect(unreadFor(db, "Beta")).toBe(0);
});

test("unreadCount survives the follow filter and sort options", () => {
  const db = createTestDb();
  const sid = seedSeries(db, "Followed", ["read", "want_to_read"]);
  setSeriesFollowStatus(db, sid, "active");
  seedSeries(db, "Unfollowed", ["want_to_read"]);

  const active = listAllSeries(db, { followStatus: "active" });
  expect(active.map((r) => r.name)).toEqual(["Followed"]);
  expect(active[0].unreadCount).toBe(1);

  const byCount = listAllSeries(db, { sort: "workCount", dir: "desc" });
  expect(byCount.find((r) => r.name === "Followed")!.unreadCount).toBe(1);
});
