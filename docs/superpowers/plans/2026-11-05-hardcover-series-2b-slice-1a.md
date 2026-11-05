# Hardcover series 2b, slice 1a: grouped series page — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A matched series page shows Hardcover's list sorted into five groups:
- main series;
- spinoffs;
- short stories & novellas;
- other books in this world;
- hidden noise, each entry with its reason.

It also adds a per-series Volumes/Issues switch, anthology tags, and progress and "next up" across all groups. The release check widens to every visible group.

**Architecture:**
- **Data:** Hardcover's member query gains each book's other series memberships.
- **Grouping:** a pure `groupSeries` (new `app/lib/series-groups.ts`) turns raw entries into a `SeriesGrouping`.
- **Source:** `SeriesSource.listMembers` keeps its signature and returns every visible member, so the release check and the add, dismiss and link actions widen with no change. A new `listGrouping` gives the page the groups and the hidden entries.
- **Page:** a pure `groupComparison` partitions 2a's comparison rows by group, and a pure `seriesStanding` derives progress and "next up".

**Tech Stack:** React Router 8, better-sqlite3 + drizzle (migration via `npx drizzle-kit generate --name …`), vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-05-hardcover-series-2b-design.md`. Slice 1's collection-contents work becomes slice **1b**, planned separately after its coverage measurement. Everything else in the spec's slice 1 is here.

## Global Constraints

- **Group order and headings, verbatim:**
  - `Main series`
  - `Spinoff: <sub-series name>` (one per spinoff)
  - `Short stories & novellas`
  - `Other books in this world`

  Then the hidden link: `Show N hidden`.
- **Hidden reasons, verbatim:** `other edition`, `duplicate`, `few readers`, `box set`, `adaptation`.
- **Tag text, verbatim:**
  - `in the anthology <title>`
  - `anthology`
  - `collection`
  - `<sub-series name> #<position>`, for deeper sub-series
- **Track switch label** `Track:` with options `Volumes` / `Issues`. The default is `volumes`.
- **`MIN_READERS = 5`.** An entry with fewer readers is hidden as `few readers`, except a main-series representative, which has no minimum (Tsalmoth has 1 reader).
- **Page loads read only the cache** (`cacheOnly: true`); actions re-fetch. This is 2a's rule.
- **A book the user owns is never hidden.** A hidden member that a library work claims shows in `Other books in this world`, tagged with the hidden reason.
- **Progress and "next up":**
  - "Done" means the status is `read`, `abandoned` or `excluded`.
  - Dismissed rows don't count.
  - Progress is per group, shown as `read/total`.
  - "Next up" names the main series' next book. Once the main series is all done, it shows `Main series done; also unread: <title> (<group name>)`.
- **Tests:** every expect-hidden or expect-absent assertion has a positive control, and every precedence test uses out-of-order input.
- **Commands:**
  - Unit: `npx vitest run <file>`
  - Full: `caffeinate -i npm test`
  - Typecheck: `npm run typecheck`
  - e2e: `caffeinate -i npx playwright test <file>`

  A failure that coincides with a `pmset -g log` Sleep entry is environmental: re-run once.

## Review Focus

1. **A series whose cached member list predates this change.** Changing the query text changes the cache key, so a page load finds nothing cached and shows "Load Hardcover comparison", as 2a does. The page must not error (Task 3 test).
2. **An entry with no authors at all.** It is treated as an anthology, so it is never an adaptation, and it can only tag a row if it has at least `MIN_READERS` readers. "Барабаны зомби" at Dresden #7 must not tag Dead Beat (Task 2 test).
3. **A hidden entry the user owns,** e.g. *Locke & Key: Omnibus 1*. It must appear in "Other books in this world", tagged `box set`. Before this change it was claimed by an ISBN link; it must not silently vanish (Task 4 test).
4. **A main series with every book done, but unread books elsewhere.** "Next up" must show the "also unread" line, and the dashboard must still list the series (Task 4 and Task 6 tests).
5. **Switching to Issues on a comic** whose main list is all compilations (Locke & Key). The main group goes empty, and the volumes go to hidden as `other edition`, which the user can switch back from. The page must render and the release check must not error (Task 3 test).

---

## File structure

| File | Responsibility |
|---|---|
| `tests/fixtures/hardcover/series-{9980,3404,13036,990}.json` (new) | Real Hardcover responses captured 2026-11-05 (Dragaera, Locke & Key, Gideon Falls, Dresden) |
| `app/lib/series-match.ts` | `RawSeriesEntry` gains `memberships`. `canonicalMembers` and `FRACTIONAL_MIN_READERS` are removed |
| `app/lib/series-groups.ts` (new) | Pure: `TrackMode`, `GroupKind`, `HiddenReason`, `GroupedMember`, `SeriesGrouping`, `groupSeries`, `visibleMembers` |
| `app/providers/types.ts` | `SeriesSource.listMembers` gets `mode` in its opts; new `listGrouping` |
| `app/providers/hardcover.server.ts` | Extended query, `parseSeriesEntries`, `listMembers` / `listGrouping` via `groupSeries` |
| `app/providers/fixture.server.ts` | Raw-entry fixtures, including a new reserved "Group Saga"; both methods via `groupSeries` |
| `drizzle/0012_series_track_mode.sql` + `app/db/schema.ts` | `series.track_mode` text, not null, default `'volumes'` |
| `app/lib/releases.server.ts`, `app/lib/series-compare.server.ts` | Pass the series' mode to `listMembers` |
| `app/lib/series-standing.ts` (new) | Pure: `groupComparison`, `seriesStanding` |
| `app/components/SeriesComparison.tsx`, `app/routes/_app.series_.$id.tsx` | Grouped rendering, hidden list, track switch, progress and next-up line, `set_track_mode` intent |
| `app/lib/dashboard.server.ts`, `app/routes/_app._index.tsx` | Async `nextUpWidget` with main and also-unread kinds |
| `e2e/series-groups.spec.ts` (new) | Grouped page end to end |

---

### Task 1: Capture fixtures and parse memberships

**Files:**
- Create: `tests/fixtures/hardcover/series-9980.json`, `series-3404.json`, `series-13036.json`, `series-990.json`. Copy each byte-for-byte from the controller's scratchpad capture, `scratchpad/hc/hardcover-series-<id>.json`; the controller gives the dispatch the absolute path.
- Modify: `app/lib/series-match.ts`: add `memberships` to `RawSeriesEntry.book`.
- Modify: `app/providers/hardcover.server.ts`: extend `SERIES_MEMBERS` with `book_series { position series { id name } }` on `book`, and extract the GraphQL-to-raw mapping into an exported pure function.
- Test: `tests/hardcover-parse.test.ts` (new)

**Interfaces:**
- Produces:
  - `RawSeriesEntry.book.memberships: { seriesId: string; name: string; position: number | null }[]`. This excludes the series being listed.
  - `export function parseSeriesEntries(seriesId: string, data: { series_by_pk: unknown }): RawSeriesEntry[] | null`. It returns null when `series_by_pk` is null, and skips entries with a null book.

- [ ] **Step 1: Write the failing test**

```ts
test("parseSeriesEntries maps a captured Dragaera response, with other memberships and no self-membership", () => {
  const data = JSON.parse(readFileSync("tests/fixtures/hardcover/series-9980.json", "utf8"));
  const entries = parseSeriesEntries("9980", data)!;
  expect(entries).toHaveLength(41);
  const jhereg = entries.find((e) => e.book.title === "Jhereg")!;
  expect(jhereg.position).toBeNull();
  expect(jhereg.book.authors).toEqual(["Steven Brust"]);
  expect(jhereg.book.memberships).toEqual([{ seriesId: "2988", name: "Vlad Taltos", position: 1 }]);
  const paths = entries.find((e) => e.book.title === "The Paths of the Dead")!;
  expect(paths.book.memberships.map((m) => m.name).sort()).toEqual(["The Khaavren Romances", "The Viscount of Adrilankha"]);
  // Positive control for the self-exclusion: no entry lists Dragaera (9980) among its memberships.
  expect(entries.some((e) => e.book.memberships.some((m) => m.seriesId === "9980"))).toBe(false);
  expect(entries.some((e) => e.book.memberships.length > 0)).toBe(true);
});

test("parseSeriesEntries returns null for a missing series", () => {
  expect(parseSeriesEntries("1", { series_by_pk: null })).toBeNull();
});
```

- [ ] **Step 2:** Run `npx vitest run tests/hardcover-parse.test.ts`. Expect a FAIL: `parseSeriesEntries` isn't exported.
- [ ] **Step 3:** Implement `parseSeriesEntries`, the query field and the type. Authors use the same `contributions` filter as today (`contribution == null || === "Author"`). `listMembers` in `hardcover.server.ts` keeps calling `canonicalMembers` until Task 3; adapt only its mapping, to `parseSeriesEntries`.
- [ ] **Step 4:** Run `npx vitest run tests/hardcover-parse.test.ts tests/hardcover.test.ts`. Expect a PASS.
- [ ] **Step 5:** Commit: `feat: capture Hardcover series fixtures; parse each book's other series memberships`.

---

### Task 2: `groupSeries`, the pure grouping rules

**Files:**
- Create: `app/lib/series-groups.ts`
- Test: `tests/series-groups.test.ts`

**Interfaces:**
- Consumes: `RawSeriesEntry` (Task 1) and `SeriesMember` (`app/providers/types.ts`).
- Produces:

```ts
export type TrackMode = "volumes" | "issues";
export type GroupKind = "main" | "spinoff" | "stories" | "other";
export type HiddenReason = "other edition" | "duplicate" | "few readers" | "box set" | "adaptation";
export const MIN_READERS = 5;
/** position: the main-series number (null outside the main group). groupPosition: the number shown in its group. */
export type GroupedMember = SeriesMember & { group: GroupKind; groupName: string | null; groupPosition: number | null; tags: string[] };
export type SeriesGroup = { kind: GroupKind; name: string | null; members: GroupedMember[] };
export type SeriesGrouping = { groups: SeriesGroup[]; hidden: { member: SeriesMember; reason: HiddenReason }[] };
export function groupSeries(seriesId: string, entries: RawSeriesEntry[], mode: TrackMode): SeriesGrouping;
export function visibleMembers(g: SeriesGrouping): GroupedMember[];
```

**`groups`:**
- Groups are in order: main, the spinoffs (largest first, then by name), stories, other.
- Empty groups are omitted.
- Members within a group are sorted by `groupPosition` (nulls last), then by title.

**The rules.** These are the decisions the tests pin; each was checked against the four fixtures.

1. **The series' authors** are the authors of the entry with the most readers.
2. **Classify each entry:**
   - **anthology:** 3 or more authors, or no authors at all;
   - **adaptation:** 1–2 authors, none of them the series' authors, and not a compilation;
   - **box set:** the title matches `/\b(box(ed)?\s?set|boxset|series set|slipcase|omnibus|collection \d+\s*[-–]\s*\d+|books? \d+\s*[-–]\s*\d+)\b/i`.

   Adaptations and box sets are hidden with that reason.
3. **Main numbering.** Use the entries' own positions if at least 2 entries have a whole-number position of at least 1. Otherwise, use the sub-series shared by the most entries (minimum 2), with that membership's positions. This is the "main sub-series"; Dragaera's is Vlad Taltos (2988).
4. **Main group: one representative per whole number of at least 1.**
   - The candidates exclude anthologies, and in `issues` mode they also exclude compilations.
   - Prefer, in this order: non-compilations by the series' authors; then any candidate by the series' authors; then anything.
   - Within that tier, take the one with the most readers.
   - **Anthology siblings at the same number:** one with at least `MIN_READERS` readers becomes the tag `in the anthology <title>` on the representative; one with fewer is hidden as `few readers`.
   - **Every other sibling** is hidden as `other edition`.
   - If a number has no representative, all its entries are hidden as `other edition`.
5. **Stories group.** It takes entries left over whose main number isn't a whole number of at least 1 (fractional, 0 or negative), plus all leftover anthologies.
   - If an entry has fewer than `MIN_READERS` readers, it is hidden as `few readers`.
   - If its normalized title matches a kept row's, it is hidden as `duplicate`. To normalize: lowercase, drop a leading "the ", and collapse non-alphanumerics to single spaces.
   - **Anthologies sharing a number with a non-anthology story** don't get their own row. Instead they tag every such story `in the anthology <title>`.
   - **Tags on rows that remain:** an anthology row gets the tag `anthology`, and a compilation that isn't an anthology gets `collection`.
6. **Everything left**, in order:
   - fewer than `MIN_READERS` readers: hidden as `few readers`;
   - title duplicates a kept row: hidden as `duplicate`;
   - a compilation, in `issues` mode or when a main sub-series is in use: hidden as `other edition`;
   - duplicates among themselves (same normalized title): keep the most-read, and hide the rest as `duplicate`.
7. **Spinoffs.** Among the entries that survive rule 6, any other series (not the main sub-series) shared by at least 2 of them is a spinoff candidate.
   - Each entry joins its largest candidate, as group `spinoff` with `groupName` = that series' name and `groupPosition` = its position there.
   - Its other candidates become tags `<name> #<position or ->`.
8. **Other group.** Survivors with no spinoff candidate go to group `other`, with `groupPosition` null. A compilation there is tagged `collection`.

- [ ] **Step 1: Write the failing tests.** Use one helper that loads a fixture through `parseSeriesEntries` (Task 1), and one helper `titles(g, kind, name?)`.

```ts
test("Dragaera: Vlad Taltos is the main series, the Khaavren Romances a spinoff, the rest other or hidden", () => {
  const g = groupSeries("9980", load("9980"), "volumes");
  expect(titles(g, "main")).toEqual(["Jhereg", "Yendi", "Teckla", "Taltos", "Phoenix", "Athyra", "Orca", "Dragon", "Issola",
    "Dzur", "Jhegaala", "Iorich", "Tiassa", "Hawk", "Vallista", "Tsalmoth: A Vlad Taltos Novel", "Lyorn"]);
  // Taltos (18 readers) beats The Book of Taltos (121, a compilation) at #4: out-of-order readers.
  expect(titles(g, "spinoff", "The Khaavren Romances")).toEqual(
    ["The Phoenix Guards", "Five Hundred Years After", "The Paths of the Dead", "The Lord of Castle Black", "Sethra Lavode"]);
  expect(member(g, "The Paths of the Dead")).toMatchObject({ groupPosition: 3.1, tags: ["The Viscount of Adrilankha #1"] });
  expect(titles(g, "other")).toEqual(["Brokedown Palace", "The Baron of Magister Valley", "The Desecrator"].sort());
  expect(g.hidden).toHaveLength(16);
  expect(reason(g, "The Book of Jhereg")).toBe("other edition");
  expect(reason(g, "Steven Brust's Jhereg - The Graphic Novel")).toBe("adaptation");
  expect(reason(g, "Baron of Magister Valley")).toBe("few readers");
  expect(g.groups.map((x) => x.kind)).toEqual(["main", "spinoff", "other"]);
});

test("Locke & Key: compilation-flagged volumes are the main series in volumes mode; Issues empties it", () => {
  const vol = groupSeries("3404", load("3404"), "volumes");
  expect(titles(vol, "main")).toEqual([1, 2, 3, 4, 5, 6].map((n) => expect.stringContaining(`Vol. ${n}:`)));
  expect(titles(vol, "other")).toEqual(["Locke & Key: Heaven and Earth", "Locke & Key: The Golden Age"]);
  expect(member(vol, "Locke & Key: Heaven and Earth").tags).toEqual(["collection"]);
  expect(vol.hidden).toHaveLength(23);
  expect(reason(vol, "Locke & Key: Omnibus 1")).toBe("box set");
  expect(reason(vol, "Locke & Key: Master Edition, Volume 1")).toBe("other edition");
  expect(reason(vol, "Добро пожаловать в Лавкрафт")).toBe("few readers");
  const iss = groupSeries("3404", load("3404"), "issues");
  expect(visibleMembers(iss)).toEqual([]);
  expect(iss.hidden).toHaveLength(31);
});

test("Gideon Falls: non-compilation volumes are the main series and every translation is hidden", () => {
  const g = groupSeries("13036", load("13036"), "volumes");
  expect(titles(g, "main")).toHaveLength(6);
  expect(g.groups.map((x) => x.kind)).toEqual(["main"]);
  expect(g.hidden).toHaveLength(11);
  expect(reason(g, "Gideon Falls. Tom 1. Czarna Stodoła")).toBe("few readers");
});

test("Dresden: 19 main books, 38 stories with anthology tags, box sets and translations hidden", () => {
  const g = groupSeries("990", load("990"), "volumes");
  expect(titles(g, "main")).toHaveLength(19);
  expect(member(g, "Dead Beat").tags).toEqual([]); // the authorless 0-reader translation at #7 must not tag it
  expect(titles(g, "stories")).toHaveLength(38);
  // The Warrior (48) is the row; Mean Streets (114, 4 authors) is its tag: out-of-order readers.
  expect(member(g, "The Warrior")).toMatchObject({ group: "stories", groupPosition: 10.3, tags: ["in the anthology Mean Streets"] });
  expect(titles(g, "stories")).not.toContain("Mean Streets");
  expect(member(g, "Side Jobs: Stories from The Dresden Files").tags).toEqual(["collection"]);
  expect(member(g, "Shadowed Souls").tags).toEqual(["anthology"]);
  expect(member(g, "Blood Lite")).toMatchObject({ group: "stories", tags: ["anthology"] });
  expect(titles(g, "stories")).toEqual(expect.arrayContaining(["A Fistful of Warlocks", "Jury Duty", "The Law", "Christmas Eve"]));
  expect(g.hidden).toHaveLength(47);
  expect(reason(g, "The Dresden Files Collection 1-6")).toBe("box set");
  expect(reason(g, "Tormenta")).toBe("other edition");
});
```

- [ ] **Step 2:** Run `npx vitest run tests/series-groups.test.ts`. Expect a FAIL: the module is missing.
- [ ] **Step 3:** Implement `groupSeries` and `visibleMembers` in `app/lib/series-groups.ts`, per the rules above. Each `GroupedMember` carries `externalId` (the book id), `title`, `authors`, `releaseDate`, `releaseYear`, and `position`: the main number in the main group, otherwise null.
- [ ] **Step 4:** Run `npx vitest run tests/series-groups.test.ts`. Expect a PASS.
- [ ] **Step 5:** Commit: `feat: group a Hardcover series into main, spinoffs, stories, other and hidden`.

---

### Task 3: The track mode and the source wiring

**Files:**
- Modify: `app/db/schema.ts`. Add `trackMode: text("track_mode", { enum: ["volumes", "issues"] }).notNull().default("volumes")` to `series`, then run `npx drizzle-kit generate --name series_track_mode`.
- Modify: `app/providers/types.ts`:
  - `listMembers(seriesId, opts?: CacheOpts & { mode?: TrackMode })`;
  - add `listGrouping(seriesId: string, opts?: CacheOpts & { mode?: TrackMode }): Promise<SeriesGrouping | null | undefined>`. It is optional (`?`) so that existing test stubs keep compiling.
- Modify: `app/providers/hardcover.server.ts`. Both methods go through `parseSeriesEntries` then `groupSeries(seriesId, entries, opts.mode ?? "volumes")`. `listMembers` returns `visibleMembers(grouping)`.
- Modify: `app/providers/fixture.server.ts`. Store the Canon and Compare fixtures as `RawSeriesEntry[]`: same titles, positions and authors, `compilation: false`, `usersCount: 100`, no memberships. Implement both methods through `groupSeries`. Add the reserved **Group Saga** fixture (series id `9003`, slug `group-saga`, author `Group Testauthor`), with these entries:

  | Position | Title | Readers | Notes |
  |---|---|---|---|
  | 1 | Group Dawn | 100 | |
  | 2 | Group Rising | 90 | |
  | 2 | Grupo Ascenso | 0 | |
  | 2.5 | Group Interlude | 40 | |
  | 2.5 | Mixed Tales | 60 | compilation; authors `Group Testauthor`, `Other One`, `Other Two` |
  | none | Group Side One | 30 | membership in "Group Side Stories" (id `9004`), #1 |
  | none | Group Side Two | 25 | membership in "Group Side Stories" (id `9004`), #2 |
  | none | Group Saga Box Set | 10 | compilation |

  Wire it the same way as Compare Saga (`booksByIsbn` for `GROUP_ISBN = "9780000000325"` → book `HC-GRP-1`; `findSeries` by id or slug; `searchWorks` title match).
- Modify: `app/lib/releases.server.ts` (`checkViaSeriesSource`) and `app/lib/series-compare.server.ts` (`loadComparison`, `memberOf`). Pass `{ mode: s.trackMode }` to `listMembers`.
- Modify: `app/lib/series-match.ts`. Delete `canonicalMembers` and `FRACTIONAL_MIN_READERS`. Delete or rewrite the tests that pinned them (`tests/series-match.test.ts`, `tests/hardcover.test.ts`), rewriting them as `listMembers` expectations against the new rules.
- Test: `tests/releases-hardcover.test.ts` (extend) and `tests/series-groups-source.test.ts` (new).

**Interfaces:**
- Consumes: `groupSeries`, `visibleMembers`, `TrackMode`, `SeriesGrouping` (Task 2); `parseSeriesEntries` (Task 1).
- Produces:
  - `series.trackMode`;
  - `SeriesSource.listGrouping`;
  - `listMembers` honouring `mode`;
  - fixture constants `GROUP_ISBN`, `GROUP_SERIES_ID = "9003"`, `GROUP_SLUG = "group-saga"`.

- [ ] **Step 1: Write the failing tests:**
  - **A release check against a stub source covers stories, spinoffs and hidden entries.** The stub's `listMembers` returns `visibleMembers(groupSeries("990", load("990"), "volumes"))`, for a followed series matched to `990` and owning only Storm Front. The check inserts a release for *The Warrior* (stories) and for *Restoration of Faith*. It inserts none for *Tormenta* (hidden). The positive control is *Fool Moon* (main), which does get a release.
  - **The fixture source groups Group Saga as designed:**
    - `listGrouping("9003")` has groups `["main", "spinoff", "stories"]`;
    - *Group Interlude* is tagged `in the anthology Mixed Tales`;
    - the hidden entries are *Grupo Ascenso* (`other edition`) and *Group Saga Box Set* (`box set`);
    - `listMembers("9003")` returns 5 members.
  - **The Issues mode safety from Review Focus 5.** `checkViaSeriesSource` on a series with `trackMode: "issues"`, whose stub returns Locke & Key's Issues grouping, inserts no releases and doesn't throw.
  - **Review Focus 1.** `listGrouping("1", { cacheOnly: true })` on an empty cache returns `undefined` for the Hardcover source. Use the existing cache-only test pattern in `tests/hardcover.test.ts`.
- [ ] **Step 2:** Run those test files. Expect a FAIL.
- [ ] **Step 3:** Implement the column, migration, source methods, fixtures and caller changes.
- [ ] **Step 4:** Run `caffeinate -i npm test`, `npm run typecheck`, and `caffeinate -i npx playwright test e2e/series-compare.spec.ts e2e/hardcover.spec.ts`. Expect all to PASS. The Compare and Canon e2e behaviour is unchanged, because their raw entries group into a single main group.
- [ ] **Step 5:** Commit: `feat: per-series track mode; sources return grouped members, widening the release check`.

---

### Task 4: Grouped comparison and standing

**Files:**
- Create: `app/lib/series-standing.ts`
- Modify: `app/lib/series-compare.server.ts`:
  - `loadComparison` uses `source.listGrouping` when present. Otherwise it builds a single main group from `listMembers` (positioned members) plus `other` (unpositioned).
  - It passes the visible plus hidden members to `compareSeries`, so owned hidden books still pair.
  - It returns `GroupedComparison`.
- Modify: `app/routes/_app.series_.$id.tsx` (loader type only).
- Test: `tests/series-standing.test.ts`, and extend `tests/series-compare-load.test.ts`.

**Interfaces:**
- Consumes: `compareSeries`, `CompareRow`, `LibraryWork` (`app/lib/series-compare.ts`); `SeriesGrouping` and `GroupKind` (Task 2).
- Produces:

```ts
export type GroupedRows = { kind: GroupKind; name: string | null; rows: CompareRow[]; read: number; total: number };
export type GroupedComparison = { groups: GroupedRows[]; extras: LibraryWork[]; inList: LibraryWork[];
  hidden: { title: string; reason: HiddenReason }[]; trackMode: TrackMode };
export function groupComparison(grouping: SeriesGrouping, cmp: Comparison, trackMode: TrackMode): GroupedComparison;
export type NextUp = { main: { title: string; workId: number | null } | null;
  also: { title: string; workId: number | null; groupName: string } | null };
export function seriesStanding(gc: GroupedComparison): NextUp;
```

**Rules:**
- **Where rows go.** A row goes to its member's group.
- **A hidden member's row** goes to the `other` group only if it's `owned`, `assumed` or `duplicate`. That row's tags include the hidden reason (via the member object). Otherwise the row is dropped, and the member is listed in `hidden`.
- **Progress.** `total` counts the non-dismissed rows. `read` counts the rows whose work is done (`read`, `abandoned` or `excluded`); a duplicate row counts as done if any of its works is.
- **`seriesStanding`:**
  - `main` is the first not-done, non-dismissed row after the last done row in the main group, else the first such row in it.
  - `also` is set only when `main` is null and the main group has a done row. It is the first not-done, non-dismissed row across the remaining groups in order, with `groupName` = `Spinoff: <name>`, `Short stories & novellas` or `Other books in this world`.

- [ ] **Step 1: Write the failing tests:**
  - **Rows go to their groups, using Group Saga data built in the test.** Own *Group Dawn* (read) and *Group Rising* (want_to_read). Then:
    - main has `read 1, total 2`;
    - stories has `0/1`;
    - spinoff has `0/2`;
    - `seriesStanding` gives `main: Group Rising`, `also: null`.
  - **Main all done.** With *Group Rising* read too, `main` is null and `also` is *Group Interlude* in `Short stories & novellas`. To test the ordering, put the stories group before the spinoff in the input: the result must still follow the group order of `grouping.groups`.
  - **A dismissed row doesn't count.** A dismissed *Group Interlude* makes `also` *Group Side One*, and stories `total 0`.
  - **Review Focus 3.** A library work linked to a hidden member's id (a box set) appears in the `other` group's rows, tagged `box set`. The positive control is the same hidden member with no owning work, which is absent from every group and present in `hidden`.
  - **The `listGrouping` fallback.** `loadComparison` with a stub that has only `listMembers` returns a `main` group of the positioned members (the existing comparison tests keep passing).
- [ ] **Step 2:** Run them. Expect a FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run tests/series-standing.test.ts tests/series-compare-load.test.ts tests/series-compare-actions.test.ts tests/series-compare-boundary.test.ts`. Expect a PASS.
- [ ] **Step 5:** Commit: `feat: comparison rows grouped, with per-group progress and two-kind next up`.

---

### Task 5: The grouped series page

**Files:**
- Modify: `app/components/SeriesComparison.tsx`. It takes a `GroupedComparison`. Render each group as a heading using the Global Constraints text, with `read/total` beside it, then 2a's table rows. The number column shows `member.groupPosition`. The title cell appends each tag as a small pill. After the groups come 2a's extras and inList lists, unchanged. Then comes `<details><summary>Show N hidden</summary>`, listing `title — reason`. The element is omitted when N is 0.
- Modify: `app/routes/_app.series_.$id.tsx`:
  - **Above the comparison:** a progress line, `Progress: Main 17/17 · Spinoff: The Khaavren Romances 4/5 · …`, joining each group's name and `read/total` with ` · `. Below it, a next-up line, either `Next up: <title>` or `Main series done; also unread: <title> (<groupName>)`.
  - **The track switch:** a form with `intent=set_track_mode` and two submit buttons, `Volumes` and `Issues`, with the current mode `aria-pressed="true"`.
  - **The action:** validate the mode against `["volumes", "issues"]` (anything else is a 400), update `series.trackMode`, and redirect back.
- Create: `e2e/series-groups.spec.ts`
- Test: `tests/routes.series-hardcover.test.ts` (extend, for `set_track_mode`).

**Interfaces:**
- Consumes: `GroupedComparison` and `seriesStanding` (Task 4); `GROUP_ISBN`, `GROUP_SERIES_ID`, `GROUP_SLUG` (Task 3).

- [ ] **Step 1: Write the failing tests:**
  - **Route.** `set_track_mode` with `issues` sets the column and redirects. With `bogus` it's a 400 and the column is unchanged. Positive control: the column starts as `volumes`.
  - **e2e:**
    1. Import Group Dawn (JSONL like `e2e/series-compare.spec.ts`, with author `Testauthor, Group.`, ISBN `9780000000325`, series `Group Saga ; bk. 1.`).
    2. Open the series and click **Match now**, then **Load Hardcover comparison**.
    3. Expect the headings `Main series`, `Spinoff: Group Side Stories` and `Short stories & novellas`.
    4. Expect the row *Group Interlude* to contain `in the anthology Mixed Tales`.
    5. Expect `Show 2 hidden`. Open it and expect `Grupo Ascenso` and `box set`.
    6. Expect the progress line to contain `Main series 1/2`, and `Next up: Group Rising`.
    7. Click **Issues**, then expect **Issues** to have `aria-pressed="true"`.
- [ ] **Step 2:** Run them. Expect a FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run tests/routes.series-hardcover.test.ts`, then `caffeinate -i npx playwright test`. Expect all to PASS.
- [ ] **Step 5:** Commit: `feat: grouped series page with hidden list, track switch, progress and next up`.

---

### Task 6: The dashboard's next up

**Files:**
- Modify: `app/lib/dashboard.server.ts`. `nextUpWidget(db, source: SeriesSource | null, limit = 5): Promise<NextUpRow[]>`.
  - For a followed series whose comparison loads with `cacheOnly`, use `seriesStanding`.
  - Otherwise, keep today's `seriesProgress` logic as `kind: "main"`.
  - `main` rows come first, then `also` rows, keeping today's sort by last read within each kind.
- Modify: `app/routes/_app._index.tsx`. Await it with `getSeriesSource(db)`, and render `also` rows in a subtler style as `<title> — <seriesName> (<groupName>)`. A row with no work id links to the series page.
- Test: `tests/dashboard.test.ts` (extend).

**Interfaces:**
- Consumes: `loadComparison` and `seriesStanding` (Task 4).
- Produces: `type NextUpRow = { seriesId: number; seriesName: string; title: string; workId: number | null; kind: "main" | "also"; groupName: string | null }`.

- [ ] **Step 1: Write the failing test (Review Focus 4).** A followed, matched series has every main book read and an unread story. It yields one row: `kind: "also"`, with the story's title and `groupName: "Short stories & novellas"`. A second followed series with an unread main book yields a `kind: "main"` row. Pass them in also-first order, and assert the `main` row is listed first.
- [ ] **Step 2:** Run it. Expect a FAIL.
- [ ] **Step 3:** Implement. Update the existing `nextUpWidget` call sites and tests for the async signature.
- [ ] **Step 4:** Run `npx vitest run tests/dashboard.test.ts tests/routes.library.test.ts`, then `caffeinate -i npm test`. Expect a PASS.
- [ ] **Step 5:** Commit: `feat: dashboard next up lists main-series books first, then also-unread`.

---

### Task 7 (controller): Measure, document, PR

- [ ] **Release counts.** On a copy of the real database, with the Hardcover token, run a release check script before (on `main`) and after (on this branch). Record the new `release` rows per series, and the inbox `new`/`seen` count. Expect an increase; the spec accepts a one-time fill. Expect rows for, e.g., Dresden stories and the Khaavren Romances.
- [ ] **Grouping on real data.** On the same copy, render `listGrouping` for the five spec series and check the groups match the spec's descriptions. Expect Transmetropolitan to stay wrongly matched; that is a manual fix.
- [ ] **ROADMAP and README.**
  - Replace the "Hardcover series comparison 2b" item with a resolved slice 1a entry, plus open items for slice 1b (collection contents) and slices 2–3.
  - Note that the member query changed, so the first page load after upgrading shows "Load Hardcover comparison" until a check or Load re-fetches.
