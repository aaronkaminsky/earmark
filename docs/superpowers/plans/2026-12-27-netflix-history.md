# Netflix History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Load a Netflix viewing file, match it at TMDB, and add only what the user ticks.

**Architecture:** Pure code in the browser reads and groups the file (`app/lib/netflix.ts`) and posts one profile's items. They are kept
as `import_item` rows in a single `netflix` batch. A background matcher stores TMDB's answer in `candidates`. The review page works out
piles and statuses from the item, the match and the saved `choice`, and adding writes through `screen.server.ts` inside `recordUndo`.

**Tech Stack:** as the repo; no new packages.

**Spec:** `docs/superpowers/specs/2026-12-27-netflix-history-design.md`

## Global Constraints

- Public repo: invented titles only (Harbor Lights, Night Ferry, Fog, Salt Roads). No real rows, figures or profile names.
- Only change to the tables: `import_item.choice` (text, nullable).
- Dropped: any row with a Supplemental Video Type; any film or episode under 5 minutes (300 s) in all.
- Missing episodes allowed for Watched: 0 up to 3 episodes, 1 for 4 to 9, 2 for 10 or more.
- Film watched: two thirds of its runtime, or 40 minutes with none. Sittings within 30 days are one viewing.
- Matches looked up again after 90 days, cleared at 180. Decided rows keep only `{kind, id}`.
- At most 50 rows per page and per press.
- Every loader and action calls `requireAuth`.

## Review Focus

- A truncated file, another CSV, or one with a byte-order mark: says what is wrong, saves nothing. (Task 1)
- Two labels that are one TMDB season ("Season 1", "Part 1"): episodes combine, one entry is written. (Task 5)
- A later file for a show already added: only seasons not seen before come back for review. (Task 2)
- A choice changed while its lookup is running: the late answer doesn't replace it. (Task 4)
- Episode numbers beyond TMDB's count: the bookmark is left empty, not impossible. (Task 5)

---

# PR 1: read and match (not linked from anywhere)

### Task 1: Read and group the file

**Files:** Create `app/lib/netflix.ts`, `tests/netflix.test.ts`

**Produces:**

```ts
export type NetflixRow = { profile: string; title: string; at: string /* "YYYY-MM-DD HH:MM:SS" UTC */; seconds: number; extra: boolean };
export type HistorySeason = { label: string; number: number | null; episodes: number[]; others: number; seconds: number; first: string; last: string; done: string };
export type HistoryItem = { key: string; name: string; kind: "movie" | "tv"; also: boolean; sittings: { day: string; seconds: number }[]; seasons: HistorySeason[] };
export function readNetflixCsv(text: string): { rows: NetflixRow[] } | { error: string };
export function profilesOf(rows: NetflixRow[]): { name: string; count: number }[]; // most rows first
export function splitTitle(title: string): { kind: "movie"; name: string } | { kind: "tv"; name: string; label: string; season: number | null; episode: number | null; episodeTitle: string };
export function groupHistory(rows: NetflixRow[], profile: string): { items: HistoryItem[]; extras: number; tooShort: number };
```

`done` is the latest of the days each episode was first watched; `last` is the last day of any. `others` counts distinct episodes with no
number. `key` is `kind|normalizeSeriesName(name)`. `also`: another profile has the same key. Days are local (`localDay`).
Error text: "That doesn't look like Netflix's viewing activity. Choose ViewingActivity.csv."

- [ ] Tests, watched failing, then code, then commit:
  - CSV: quoted commas, doubled quotes, `\r\n`, newline inside quotes, BOM; missing `Title` or `Start Time` column gives the error; a header alone gives no rows.
  - `splitTitle`: "Harbor Lights: Season 2: The Pier (Episode 4)" → name, label "Season 2", 2, 4, "The Pier"; each of Series, Volume, Part, Book,
    Chapter, Collection with a number; "Fog: Limited Series: One (Episode 1)" → season null, label "Limited Series"; "Harbor: Lights: Season 1: A: B
    (Episode 2)" → name "Harbor: Lights", title "A: B"; "Harbor Lights: The Lost Year: Tide (Episode 3)" → label "The Lost Year", null;
    "Harbor Lights:  1: Tide (Episode 3)" → 1; "Night Ferry" and "Night Ferry: Part 2" → films; ": Season 1: Tide (Episode 1)" doesn't throw.
  - `groupHistory`: extras and under-5-minute titles dropped and counted; two 3-minute sittings of one episode kept; a row at 23:30 UTC on
    the last of a month falls on the local day (set `process.env.TZ`); `done` ignores a later rewatch; `also` only from other profiles and
    never from their dropped rows.

### Task 2: Column and staging

**Files:** Create `drizzle/0033_import_choice.sql`, `app/lib/history.server.ts`, `tests/history.test.ts`; Modify `drizzle/meta/_journal.json`,
`app/db/schema.ts`, `app/lib/catalog.server.ts` (event source), `app/routes/_app.import.tsx`, `app/routes/_app.import_.$batchId.tsx`

**Produces:** `NETFLIX = "netflix"`; `parseItems(json: string): HistoryItem[] | null`;
`stageHistory(db, items: HistoryItem[]): { added: number; updated: number; known: number }`. `raw` holds the item.

- [ ] Tests, then code, then commit: staging twice leaves one row per key; an undecided row takes the new figures and keeps its choice and
  match; an added or left-out row stays, and a later file brings a second row holding only labels, or film sittings after its last day, not
  seen before; bad JSON or wrong shapes give null; `/import` doesn't list the batch and `/import/<id>` is 404 for it.

### Task 3: TMDB genres and running time

**Files:** Modify `app/providers/types.ts`, `app/providers/tmdb.server.ts`, `tests/tmdb.test.ts`

**Produces:** `ScreenMovie.genres?: number[]`, `ScreenMovie.runtime?: number | null` (minutes), `ScreenShow.genres?: number[]`, `ScreenSeason.name?: string | null`.

- [ ] Tests on `movie()` and `show()`, then code, then commit.

### Task 4: Matching

**Files:** Create `app/lib/history-match.server.ts`, `tests/history-match.test.ts`; Modify `app/lib/screen.server.ts` (`clearUnconfirmed`)

**Produces:**

```ts
export type Match = { at: string; check: boolean; others: ScreenHit[] } & ({ kind: "tv"; show: ScreenShow } | { kind: "movie"; movie: ScreenMovie } | { kind: null });
export type MatchStub = { kind: "movie" | "tv"; id: number };
export function matchItem(source: ScreenSource, item: HistoryItem, stub: MatchStub | null, now: Date): Promise<Match>;
export function runHistoryMatch(db: Db, source: ScreenSource, now?: () => Date): Promise<{ failed: string | null }>;
export function maybeStartHistoryMatch(db: Db, source: ScreenSource | null): boolean;
export const isHistoryMatchRunning: () => boolean;
```

Names agree by `normalizeSeriesName`, trying the name and then the name without parentheses. Own kind first, then the other. `check` when more
than one exact hit. `others`: up to 6, without overviews. Item status: `needs_review` when matched, `unresolved` when not. Four at a time. An
outage ends the run, leaves the rest `pending`, and rests a minute. An answer is saved only if the row's `updated_at` is unchanged.

- [ ] Tests, then code, then commit: exact match; two of a name is `check`; near miss isn't a match; film found as a show and the reverse; a
  stub is fetched by number and not searched; outage leaves pending and a second run finishes; a row changed meanwhile keeps its change; at 91
  days it is asked again; at 181 days `clearUnconfirmed` leaves only the stub and `pending`, and a decided row is untouched.

### Task 5: What each row becomes

**Files:** Create `app/lib/history.ts` (client-safe), `tests/history-rules.test.ts`

**Produces:**

```ts
export type Choice = { tick?: boolean; follow?: boolean; status?: HistoryStatus; stay?: true; seasons?: Record<string, { off?: boolean; status?: HistoryStatus }>; places?: Record<string, number> };
export type HistoryStatus = "read" | "abandoned" | "in_progress";
export type Pile = "yours" | "children" | "barely" | "unmatched";
export type SeasonView = { number: number; watched: number; of: number | null; stoppedAt: number | null; status: HistoryStatus; off: boolean; first: string; last: string; done: string };
export function seasonsOf(item: HistoryItem, show: ScreenShow, choice: Choice): { seasons: SeasonView[]; unplaced: string[] };
export function filmOf(item: HistoryItem, movie: ScreenMovie, choice: Choice): { status: HistoryStatus; viewings: string[]; first: string; last: string };
export function pileOf(item: HistoryItem, match: Match | null, choice: Choice): Pile;
export function isTicked(pile: Pile, choice: Choice): boolean;
```

A label is placed by `choice.places`, then its number, then TMDB's season name, then a show's only season. `stay` keeps a row the user matched
by hand in "unmatched", ticked. Viewings are groups of sittings no more than 30 days apart that reach the watched mark; if only all of
them together do, the last day. TMDB genres: Kids 10762, Family 10751, Animation 16.

- [ ] Tests, then code, then commit: the watched rule at 3 (3, 2), 9 (8, 7) and 10 (8, 7); unknown count is abandoned; every Review Focus line
  named for this task; each pile, and that the lower pile wins; choices override; film at two thirds and just under, no runtime at 40 minutes.

### Task 6: PR 1

- [ ] Run the parser on a private copy of a real file, printing counts only. Typecheck, unit tests in two shards, e2e. Self-review. Push, open PR.

---

# PR 2: review and add

### Task 7: Adding

**Files:** Modify `app/lib/history.server.ts`, `app/lib/screen.server.ts` (`addHistoryShow`, `addHistoryFilm`), `app/lib/added-from.server.ts`, tests

**Produces:** `addRows(db, ids: number[], now?): { added: number }`, `leaveOut(db, ids)`, `putBack(db, id)`, `lastWatched(db, workId): string | null`

One `recordUndo` per press, labelled `Added 48 from Netflix` (or the title for one). Events: source `netflix`, `occurredAt` only for Watched,
`rawData` `{first, last, watched}`. An existing entry keeps everything; dates are added if it is Watched with none dated, or, where Netflix
already gave dates, those not there. No follow without the tick; `suppressSeriesSuggestion` for a series with no earlier entry and no follow.

- [ ] Tests, then code, then commit: new show, stopped season with last episode, Pick up again on Now, off seasons, film viewings; existing entries;
  add twice; nothing in Now, Next up, suggestions or Releases; undo restores rows; put back matches the same number again; "from Netflix history".

### Task 8: Load and review pages

**Files:** Create `app/routes/_app.import_.netflix.tsx`, `app/components/HistoryLoad.tsx`, `app/components/HistoryRow.tsx`,
`tests/routes.history.test.ts`; Modify `app/routes/_app.import.tsx`, `app/providers/fixture.server.ts`

Page at `/import/netflix`: `?pile=yours|children|barely|unmatched|done&year=2019&page=2`, ordered by last watched, newest first. Intents:
`load`, `choose` (id, choice patch), `tick_all`, `match` (id, kind, tmdbId), `find` (id, q), `add`, `leave`, `put_back`. The page refreshes every
2 seconds while matching runs. With no TMDB token it says one is needed. Upload limit 8 MB of JSON.

- [ ] Tests on loader and each intent, then code, then commit.

### Task 9: Stopped-at line on the season page

**Files:** Modify `app/components/YourCopy.tsx`, `app/routes/_app.works.$id.tsx`, tests

- [ ] Abandoned season or film: "Stopped at episode 4 of 10 · last watched Mar 3, 2019", either half alone if the other is unknown. Commit.

### Task 10: Browser test, docs, PR 2

**Files:** Create `e2e/history.spec.ts`; Modify `ROADMAP.md`, `README.md`

- [ ] Two profiles in an invented file: load, pick, tick, leave and return, add, undo. Look at the page at desktop and phone width. All checks, self-review, PR.
