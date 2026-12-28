import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { importBatch, importItem } from "../app/db/schema";
import { parseItems, stageHistory } from "../app/lib/history.server";
import type { HistoryItem } from "../app/lib/netflix";

type TestDb = ReturnType<typeof createTestDb>;
const season = (label: string, episodes: number[], day = "2019-03-02") =>
  ({ label, number: Number(label.split(" ")[1]) || null, episodes, others: 0, seconds: 2400 * episodes.length, first: day, last: day, done: day });
const lights = (...seasons: HistoryItem["seasons"]): HistoryItem => ({ key: "tv|harbor lights", name: "Harbor Lights", kind: "tv", also: false, sittings: [], seasons });
const ferry = (...days: string[]): HistoryItem =>
  ({ key: "movie|night ferry", name: "Night Ferry", kind: "movie", also: false, sittings: days.map((day) => ({ day, seconds: 6000 })), seasons: [] });
const rows = (db: TestDb) => db.select().from(importItem).orderBy(importItem.id).all().map((r) => ({ ...r, item: JSON.parse(r.raw) as HistoryItem }));
const decide = (db: TestDb, id: number, status: "resolved" | "skipped") => db.update(importItem).set({ status }).where(eq(importItem.id, id)).run();

test("loading a file twice leaves one row for each title, in one batch", () => {
  const db = createTestDb();
  const items = [lights(season("Season 1", [1, 2])), ferry("2019-05-01")];
  expect(stageHistory(db, "netflix", items)).toEqual({ added: 2, updated: 0, known: 0 });
  expect(stageHistory(db, "netflix", items)).toEqual({ added: 0, updated: 0, known: 2 });
  expect(rows(db).map((r) => [r.item.name, r.status])).toEqual([["Harbor Lights", "pending"], ["Night Ferry", "pending"]]);
  expect(db.select().from(importBatch).all().map((b) => b.source)).toEqual(["netflix"]);
});

test("a row not decided yet takes a later file's figures and keeps what was chosen", () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [lights(season("Season 1", [1]))]);
  db.update(importItem).set({ status: "needs_review", candidates: '{"kind":"tv"}', choice: '{"tick":false}' }).run();
  expect(stageHistory(db, "netflix", [lights(season("Season 1", [1, 2]))])).toEqual({ added: 0, updated: 1, known: 0 });
  expect(rows(db)).toMatchObject([{ status: "needs_review", candidates: '{"kind":"tv"}', choice: '{"tick":false}', item: { seasons: [{ episodes: [1, 2] }] } }]);
});

test("after a title is added, a later file brings back only what is new", () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [lights(season("Season 1", [1])), ferry("2019-05-01")]);
  for (const r of rows(db)) decide(db, r.id, "resolved");
  const later = [lights(season("Season 1", [1, 2]), season("Season 2", [1])), ferry("2019-05-01", "2021-06-01")];
  expect(stageHistory(db, "netflix", later)).toEqual({ added: 2, updated: 0, known: 0 });
  expect(rows(db).slice(2)).toMatchObject([
    { status: "pending", item: { name: "Harbor Lights", seasons: [{ label: "Season 2" }] } },
    { status: "pending", item: { name: "Night Ferry", sittings: [{ day: "2021-06-01" }] } },
  ]);
  expect(rows(db)[2].item.seasons).toHaveLength(1);
  expect(stageHistory(db, "netflix", later)).toEqual({ added: 0, updated: 0, known: 2 });
  expect(rows(db)).toHaveLength(4);
});

test("a title left out stays out", () => {
  const db = createTestDb();
  stageHistory(db, "netflix", [lights(season("Season 1", [1]))]);
  decide(db, rows(db)[0].id, "skipped");
  expect(stageHistory(db, "netflix", [lights(season("Season 1", [1]), season("Season 2", [1]))])).toEqual({ added: 0, updated: 0, known: 1 });
  expect(rows(db)).toHaveLength(1);
});

test("only well-formed items are taken", () => {
  const good = [lights(season("Season 1", [1])), ferry("2019-05-01")];
  expect(parseItems(JSON.stringify(good))).toEqual(good);
  for (const bad of ["", "{}", "[1]", "[]", JSON.stringify([{ ...good[0], kind: "book" }]), JSON.stringify([{ ...good[1], sittings: [{ day: "May", seconds: 1 }] }]),
    JSON.stringify([{ ...good[0], seasons: [{ ...good[0].seasons[0], episodes: ["1"] }] }]), JSON.stringify([{ ...good[1], sittings: [] }]), JSON.stringify([{ ...good[0], seasons: [] }])]) {
    expect(parseItems(bad), bad).toBeNull();
  }
});
