# Data gaps by media type — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tidy up and the book page stop treating a movie, TV show or podcast with no creators as a data gap, and the no-year list stops calling everything a book.

**Architecture:** A new client-safe module `app/lib/media.ts` holds one rule (`CREATOR_MEDIA_TYPES = ["book"]`) and a display label per media type. `listDataGaps` filters the creator gap on it through a bound JSON parameter, and adds `mediaType` to no-year rows. The Tidy page retitles the no-year list and tags non-book rows. The book page uses the rule to pick the gap hint or plain gray text for "No creators".

**Tech Stack:** React Router 8, better-sqlite3 raw SQL, Tailwind 4 (Paper palette), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-media-type-gaps-design.md`

## Global Constraints

- Colors from the Paper palette only (gray-*, orange-*), WCAG AA in light and dark.
- SQL takes the media-type list as a bound parameter, never by string interpolation.
- `app/lib/media.ts` must not be `.server.ts`: the book page renders with it.
- No migration. `gap_ignore` and its kinds are unchanged.
- Do not touch the existing duplicated `MEDIA_TYPES` constants in `_app.works.$id.tsx`, `_app.series_.new.tsx` or `_app.scan.tsx`.

## Review Focus

- A podcast or TV show with no creators and no year: absent from the creators list, present (tagged) in the no-year list. Pinned in Task 1's test with a `tv` row.
- An already-recorded `no_creators` Ignore on a movie must not error or reappear anywhere. Covered by the query only ever filtering more rows out.
- `tidyCount` (nav badge) must drop with the list; it reuses `listDataGaps`, pinned in Task 1.
- The book page's two "No creators" spots (byline and Creators section summary) must agree. Pinned in Task 2 by counting both.

---

### Task 1: The rule, the Tidy query, and the Tidy page labels

**Files:**
- Create: `app/lib/media.ts`
- Modify: `app/lib/tidy.server.ts` (`DataGaps.noYear` type, the two gap queries)
- Modify: `app/routes/_app.tidy.tsx:191-200` (no-year list)
- Test: `tests/tidy.test.ts`, `tests/routes.tidy.test.ts`, `tests/media.test.ts` (new)

**Interfaces:**
- Produces: `CREATOR_MEDIA_TYPES: readonly string[]` (exactly `["book"]`), `expectsCreators(mediaType: string): boolean`, `mediaTypeLabel(mediaType: string): string` returning `"Book" | "Movie" | "TV" | "Podcast"`, falling back to the raw value.
- Produces: `DataGaps["noYear"]` rows become `{ workId: number; title: string; mediaType: string }`.

- [ ] **Step 1: Write the failing tests**

In `tests/media.test.ts`:

```ts
import { expect, test } from "vitest";
import { expectsCreators, mediaTypeLabel } from "../app/lib/media";

test("only books expect creators", () => {
  expect(expectsCreators("book")).toBe(true);
  for (const t of ["movie", "tv", "podcast"]) expect(expectsCreators(t)).toBe(false);
});

test("media type labels", () => {
  expect(["book", "movie", "tv", "podcast"].map(mediaTypeLabel)).toEqual(["Book", "Movie", "TV", "Podcast"]);
});
```

In `tests/tidy.test.ts`, give `addWork` an optional `mediaType` (passed to the `work` insert), update the existing `noYear` expectations to include `mediaType: "book"`, and add:

```ts
test("a movie or show with no creators is not a creator gap, but a missing year still is", () => {
  const db = createTestDb();
  const book = addWork(db, "Plain Book", { creator: false });
  const movie = addWork(db, "Film", { creator: false, year: null, mediaType: "movie" });
  const show = addWork(db, "Show", { creator: false, year: null, mediaType: "tv" });
  const gaps = listDataGaps(db);
  expect(gaps.noCreators.map((g) => g.workId)).toEqual([book]);
  expect(gaps.noYear).toEqual([
    { workId: movie, title: "Film", mediaType: "movie" },
    { workId: show, title: "Show", mediaType: "tv" },
  ]);
  expect(tidyCount(db)).toBe(3);
});
```

(If `tidyCount` on this fresh db includes anything besides these three gaps, assert against `1 + 2` plus that baseline computed on an empty `createTestDb()`.)

In `tests/routes.tidy.test.ts`, the "four sections" test's `noYear` fixture gains `mediaType: "book"` and a second row `{ workId: 24, title: "Filmy", mediaType: "movie" }`; then assert:

```ts
expect(gapSection).toMatch(/>No year</);
expect(gapSection).not.toContain("Books with no year");
const filmRow = gapSection.match(/<li[^>]*>(?:(?!<\/li>)[\s\S])*href="\/works\/24"[\s\S]*?<\/li>/)?.[0] ?? "";
expect(filmRow).toContain(">Movie<");
const bookRow = gapSection.match(/<li[^>]*>(?:(?!<\/li>)[\s\S])*href="\/works\/23"[\s\S]*?<\/li>/)?.[0] ?? "";
expect(bookRow).not.toMatch(/>(Book|Movie|TV|Podcast)</);
```

Update the Ignore-button count in that test from 3 to 4. Update the "empty sections" fixture unchanged (empty arrays need no shape change).

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/media.test.ts tests/tidy.test.ts tests/routes.tidy.test.ts`
Expected: FAIL (`media.ts` missing; movie still in `noCreators`; no `mediaType`; title still "Books with no year").

- [ ] **Step 3: Implement**

- `app/lib/media.ts`: the three exports above, with a one-line doc comment saying why it is not `.server.ts`.
- `tidy.server.ts`: the creator query adds `AND w.media_type IN (SELECT value FROM json_each(?))`, binding `JSON.stringify(CREATOR_MEDIA_TYPES)` before the kind. The year query selects `w.media_type mediaType`.
- `_app.tidy.tsx`: the no-year `GapList` title becomes `"No year"`; each row shows, after the title link and only when `g.mediaType !== "book"`, a tag `<span className="rounded bg-gray-100 px-1.5 py-px text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">{mediaTypeLabel(g.mediaType)}</span>`. Keep the title link and tag together on the left, the Ignore form on the right.

- [ ] **Step 4: Run to verify they pass, then the whole suite**

Run: `npx vitest run tests/media.test.ts tests/tidy.test.ts tests/routes.tidy.test.ts` → PASS; then `npm test` and `npm run typecheck` → all green.

- [ ] **Step 5: Commit**

```bash
git add app/lib/media.ts app/lib/tidy.server.ts app/routes/_app.tidy.tsx tests/media.test.ts tests/tidy.test.ts tests/routes.tidy.test.ts
git commit -m "feat: only books count as missing creators; the no-year list tags movies and shows"
```

### Task 2: The book page's "No creators"

**Files:**
- Modify: `app/routes/_app.works.$id.tsx:325` and `:350`
- Test: `tests/work-page-render.test.ts`

**Interfaces:**
- Consumes: `expectsCreators(mediaType: string): boolean` from Task 1.

- [ ] **Step 1: Write the failing test**

Give `makeWork` an `authors: []`-friendly path and an optional `mediaType` (set with the same `db.update(work)` as `year`), then:

```ts
test("a movie with no creators says so plainly; a book with none keeps the gap hint", async () => {
  const { GAP } = await import("../app/lib/ui");
  const gapNoCreators = `<span class="${GAP}">No creators</span>`;
  const movie = await render(await makeWork({ authors: [], mediaType: "movie" }));
  expect(movie.match(/No creators/g)).toHaveLength(2);
  expect(movie).not.toContain(gapNoCreators);
  const book = await render(await makeWork({ authors: [] }));
  expect(book.match(new RegExp(gapNoCreators.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"), "g"))).toHaveLength(2);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/work-page-render.test.ts`
Expected: FAIL (the movie's "No creators" still carries the gap class).

- [ ] **Step 3: Implement**

At both spots, render `<span className={GAP}>No creators</span>` when `expectsCreators(w.mediaType)`, else `<span className="text-gray-500 dark:text-gray-400">No creators</span>`.

- [ ] **Step 4: Run to verify it passes, then the whole suite**

Run: `npx vitest run tests/work-page-render.test.ts` → PASS; `npm test` and `npm run typecheck` → green.

- [ ] **Step 5: Commit, and update the ROADMAP**

Remove the "Decide which fields each media type expects" item from ROADMAP `### Features`, and add a Done line dated 2026-12-13 at the top of `## Backlog — done`: "**Data gaps by media type:** only books count as missing creators, in Tidy up and on the book page; the no-year list is titled "No year" and tags movies and shows."

```bash
git add app/routes/_app.works.\$id.tsx tests/work-page-render.test.ts ROADMAP.md
git commit -m "feat: book page shows a movie's missing creators as plain text; roadmap"
```
