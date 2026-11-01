# Hardcover series comparison: design (slice 2, delivered as 2a + 2b)

**Why.** Slice 1 (PR #65, `2026-10-25-hardcover-series-source-design.md`) matched series to Hardcover and drove releases from Hardcover's canonical lists. It did not let the user *see* a series against that list, or fix what doesn't line up. Measured on the real library after slice 1's first check and the user's triage (2026-10-26 to 10-31):
- **Matches:** 25 of 26 follows matched automatically. Bioforms (an alias, Hardcover's "Dogs of War") and Runaways (wrong sub-series) needed the manual URL fix.
- **Links:** 130 of 172 works in matched series are identity-linked (76%). 26 unlinked works hold a position. 1 duplicate group is visible in the ISBN cache.
- **Triage:** of the Hardcover rows, 76 were added and 20 dismissed (79% accepted). Of the old author-search rows, 18 were added and 67 dismissed. 12 of those 18 were Tchaikovsky's non-series books; at most 6 were real "Hardcover missed it" cases.
- **Triage itself created the problems this slice fixes.** Three series now hold two works at one position:
  - **Gideon Falls #4**, "Vol. 4" and "Vol. 4: The Pentoculus": a duplicate made by adding a book the user already owned, because the owned copy wasn't linked.
  - **Locke & Key #1**, "Vol. 1" and "Omnibus 1": an omnibus.
  - **Kingkiller #3**, *The Slow Regard of Silent Things* (Hardcover: 2.5) and *The Doors of Stone*: a wrong position.
- **Hidden clutter:** 114 old "Find missing books" author-search rows sit unreviewed on series pages.
- **Read history:** books marked *read* from the inbox record no read event, so one marked read today can't become "last read" over a dated read.

## Decisions (locked with the user, 2026-10-31)

- **Placement:** the comparison **replaces the series page's book list** for matched and manual series. Unmatched series keep today's list.
- **Merging duplicates:** **preview + confirm**, no undo; backups are the safety net. Work-merge undo stays a ROADMAP item.
- **Positions:** per-row **"Use X"** plus **apply-all with a preview**. Only works *identity-linked* to that Hardcover book are ever re-positioned; guessed pairings are never rewritten.
- **Added after a user-perspective review:**
  - "Same as…" pairing of an extra with a missing book;
  - recording a read event when adding a book as read;
  - a "Needs review" worklist on `/series`.
- **Delivery:** **two PRs from this spec.**
  - **2a:** the comparison and its per-row actions, plus the read-event fix.
  - **2b:** duplicates and merge, apply-all positions, bulk add, old-row cleanup, rename, and the worklist.

## The comparison model: `app/lib/series-compare.server.ts`

The core is a pure function, so it can be tested without the database or the UI:

```ts
type LibraryWork = {
  workId: number; title: string; author: string | null; position: number | null; status: string | null;
  linkedBookId: string | null;   // external_id provider 'hardcover' for this work
  isbnBookId: string | null;     // Hardcover book id from the cached lookup of this work's first ISBN
};
type ReleaseRef = { id: number; matchKey: string; state: "new" | "seen" | "added" | "dismissed" };

type CompareRow =
  | { kind: "owned"; member: SeriesMember; work: LibraryWork; via: "link"; positionDiffers: boolean }
  | { kind: "assumed"; member: SeriesMember; work: LibraryWork; via: "isbn" | "title" | "position" }
  | { kind: "duplicate"; member: SeriesMember; works: LibraryWork[] }
  | { kind: "missing"; member: SeriesMember; release: ReleaseRef | null }
  | { kind: "dismissed"; member: SeriesMember; release: ReleaseRef };

compareSeries(members: SeriesMember[], works: LibraryWork[], releases: ReleaseRef[]):
  { rows: CompareRow[]; extras: LibraryWork[]; inList: LibraryWork[] }
```

**Pairing.** For each member in canonical order, the works that point at it are collected by any of four routes:
- **link:** `linkedBookId === member.externalId`;
- **isbn:** `isbnBookId === member.externalId`;
- **title:** `matchKey(title, author)` equals the member's, plain or with parentheticals stripped (as `checkViaSeriesSource` does);
- **position:** only for a work with no `linkedBookId` and no `isbnBookId`, and only when no other route already claimed a work for this member.

A work pairs with at most one member: the first member, in canonical order, that claims it by link, isbn or title; position only as a last resort. The row kind follows from what was collected:
- **0 works:** `dismissed` if a release with the member's matchKey is `dismissed`; otherwise `missing`, carrying the pending release if one exists.
- **1 work:** `owned` (via link) or `assumed` (via isbn, title or position). `positionDiffers` is true when the member has a position and the work's `series_work.position` differs. It is set only for linked works, per the position decision.
- **2 or more works:** `duplicate`.

**Extras** are the library works in the series that paired with no member. Those whose cached ISBN book lists this Hardcover series (`LibraryWork.inHardcoverList`) are reported apart, as `inList`: they are in Hardcover's list but not one of its canonical numbered entries (`canonicalMembers` drops compilations, and unpositioned books when any position exists). The page shows them under "In Hardcover's list, not a numbered entry", with "Same as…" and the position control but no "Remove from series".

**Inputs, cache-only.** The page never makes network calls on load. Two pieces of slice-1 infrastructure gain a `cacheOnly` option:
- `cachedPostJson` with `cacheOnly: true` returns `null` on a miss instead of fetching.
- `SeriesSource.listMembers` and `booksByIsbn` accept `{ cacheOnly?: boolean }`. `listMembers` returns `undefined` (as distinct from `null`, meaning "series not found") when the cache misses.

`loadComparison(db, source, seriesId, { cacheOnly })` assembles the inputs:
- the members;
- each work's first ISBN, the cached ISBN-to-book lookup, and its `hardcover` link;
- the follow's releases.

It returns `null` when the members aren't cached. The page then shows today's list plus a **Load Hardcover comparison** button, which runs `loadComparison` with `cacheOnly: false`: one members query plus any uncached ISBN lookups, all throttled.

## Actions (all on the series page, all redirect back to it)

**2a:**
- **Add missing** (`intent=compare_add`, `bookId`, `status`): `addSeriesMember(db, seriesId, member, status)`.
  - Ingests a `WorkCandidate` with `provider: "hardcover"`, `externalId: bookId`, and the series name and position. That writes the identity link.
  - Links the work into the series at the member's position, and upserts the library entry with `status`.
  - Records a read event per the read-event rule below.
  - Marks a pending or dismissed release with the same matchKey for this follow as `added`.
  - Works on followed and unfollowed series alike. The member is re-read from the cached list, never trusted from the form.
- **Dismiss missing** (`compare_dismiss`): followed series only. It upserts the follow's release row for that member, in the same shape as slice 1's Hardcover inserts, with state `dismissed`. On an unfollowed series the button isn't shown, because there is no follow to hold the dismissal.
- **Dismissed rows** show **Add** (the same `compare_add`). Adding *is* the restore; there is no separate un-dismiss.
- **Link** on an assumed row (`compare_link`, `workId`, `bookId`) inserts `external_id(work, hardcover, bookId)`.
  - If that book is already linked to a different work, nothing is written and the page says "already linked to <title>". The row is then really a duplicate for 2b.
  - The work becomes `owned`, and may then show "Use X".
- **"Same as…"** on an extra (`compare_pair`, `workId`, `bookId`): a select of this series' `missing` and `dismissed` members. It does the same as Link for the chosen member, and marks that member's release `added` if one exists. This fixes a missed link *without* creating a duplicate: the Gideon Falls case.
- **Use X** on an owned row with `positionDiffers` (`compare_position`, `workId`) sets `series_work.position` to the member's position. The server re-checks that the work is linked to that member.
- **Remove from series** on an extra uses the existing `remove_work` intent. The work stays in the library.

**2b:**
- **Merge…** on a duplicate row reveals an inline preview of the works side by side: title, ISBNs, status, rating, notes, series with positions, and Hardcover link.
  - It keeps, by default, the linked work, else the one with a library entry, else the lowest id. A **Keep this one instead** option swaps the choice.
  - The preview says, verbatim, "This can't be undone. Your nightly backup is the safety net."
  - **Confirm merge** (`compare_merge`, `keepId`, `mergeId`) calls the existing `mergeWorks(db, keepId, mergeId)`. The server checks both works are in this series.
- **Apply all positions.** A banner reads "N positions differ from Hardcover". **Review** expands the list of every change (title, old → new), and **Apply all** (`compare_positions_all`) applies exactly the owned-and-linked `positionDiffers` rows, recomputed on the server.
- **Add all missing as…** (`compare_add_all`, `status`) runs `addSeriesMember` for every `missing` member, but not `dismissed` ones: re-adding something you dismissed should be deliberate.
- **Dismiss old suggestions.** "Dismiss N old author-search suggestions" (`compare_dismiss_old`) appears when a matched, followed series has pending releases whose provider isn't `hardcover`. It dismisses exactly those.
- **Rename to "<Hardcover name>"** appears when `hardcover_name` differs from the series name. It posts the existing `rename` intent, which already refuses a name collision.

## The read-event fix (2a)

`addReleaseToLibrary` and `addSeriesMember` record `addConsumptionEvent(db, workId, { source: "manual", occurredAt: <now, ISO> })` when the resulting status is `read` or `in_progress`. The status is skipped when `preserveExistingStatus` kept an existing entry.

**The event is dated now, and only the date changes behaviour.** `seriesProgress` picks "last read" among every work with status `read`, ordering by its latest `occurred_at` (missing counts as empty) and then its latest `source_ordinal`, with ties going to the later position. A read work with *no* event and one with an *undated* event therefore compare identically: an undated event is equivalent to no event for "last read" and "next up", and never moves "last read" past an imported read. `/add` records manual events with a null `occurred_at`. Marking a book read is a statement about now, so the dated event makes the book the series' last read. `/add`'s undated behaviour is left alone here; dating it too is part of the read-dates item below. No backfill is needed for earlier inbox reads: an undated event would change nothing that is shown.

## Needs-review worklist (2b)

`/series` gains a **Needs review** filter, plus a small badge per row giving the count of items to look at. For each matched or manual series, the count comes from `loadComparison(…, { cacheOnly: true })`:
- duplicates;
- assumed rows;
- `positionDiffers` rows;
- old pending author-search suggestions.

`missing` rows are deliberately not counted: they belong to the inbox. A series whose members aren't cached shows no badge rather than a guess. All of this is read from the cache only: about 100 small reads for 98 series, with no network.

## Page layout (matched or manual series)

The top of the page is unchanged: last read, next up, the follow controls and the slice-1 Hardcover line. The book list is replaced by the comparison:

```
#     Hardcover                     Your library
1     Storm Front                   ✓ Storm Front · read
4     Summer Knight                 ⚠ Summer Knight Deluxe · read   (assumed by title)  [Link]
4.5   Backup                        — missing                        [status ▾][Add][Dismiss]
7     Dead Beat                     ⧉ 2 copies: Dead Beat · Dead Beat (Roc)          [Merge…]   (2b)
12    Changes                       ✓ Changes · read   position 13 → 12                [Use 12]
16    Peace Talks                   dismissed                        [Add]

Not in Hardcover's list
      Dresden Omnibus Vol. 1        [Same as… ▾] [Remove from series]
```

In 2b, the banners for apply-all positions, add all missing, dismiss old suggestions and rename sit directly above the table. The existing candidates panel ("Find missing books" results) stays below the table, unchanged.

## Testing

**Unit tests** (`tests/series-compare.test.ts`, for the pure `compareSeries`):
- **Owned:** owned via link.
- **Assumed:** via isbn, title (plain and stripped), and position; position only for a work with no link and no isbn book.
- **Duplicates:** two works on one member by any mix of routes (link + isbn, isbn + title).
- **Missing and dismissed:** missing with a pending release, missing with no release, and dismissed.
- **Extras:** a work matching no member.
- **Pairing order:** a work paired once even when two members claim it by title.
- **`positionDiffers`:** set only on linked rows.
- **Ordering:** canonical order with out-of-order input. Every expect-empty assertion gets a positive control.

**Route tests** (2a), one per intent:
- the happy path;
- the server re-validates (a forged `bookId` not in the list is a 400; a work not in the series is a 400);
- `compare_dismiss` on an unfollowed series is a 400;
- `compare_link` refuses when the book is already linked elsewhere;
- `compare_add` with status `read` records a consumption event, and with `want_to_read` does not;
- the inbox's `addReleaseToLibrary` gets the same read-event test.

**2b route tests:**
- merge is guarded to works in the series, and the kept work keeps its link;
- apply-all applies exactly the recomputed set;
- add-all skips dismissed members;
- dismiss-old touches only non-hardcover pending rows;
- rename goes through the collision guard;
- the worklist counts match a seeded comparison.

**e2e:** one spec per PR, on the reserved "Canon Saga" fixture.
- **2a:**
  - the series page shows the comparison;
  - add a missing book as read, and "last read" moves;
  - dismiss then re-add;
  - "Same as…" pairs an extra.
- **2b:** merge a seeded duplicate through the preview, then apply all positions.

## Out of scope; recorded on the ROADMAP as a "Library maintenance" phase

- **Merge any two works** from the work page (a "Merge into…" picker, like Creators). Slice 2 only finds duplicates within matched series.
- **Read dates:** set or edit when a book was read, and record re-reads.
- **Delete a work** added by mistake. Today the closest thing is the "excluded" status.
- **Add a book no provider finds:** manual entry on `/add`.
- **Edit a work's ISBN or editions** (identity links depend on ISBNs) and its cover (the cover item already exists).
- **Undo for merge and delete**, which matters more once merges are routine.
- **A check-in-progress indicator** for the long release check, which also disables the Check button while one is running. Measured: the user saw the first check as finished while it kept running server-side for about 1.5 more minutes.
- **Automatic omnibus coverage** (which books an omnibus contains), comparisons for unmatched series, and creator follows.
