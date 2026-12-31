# This is a project to create an app to track media series

## Functional

The primary purpose of this app is to track book, movie, tv, or podcast series that I am watching and enjoying.  The main problem to be solved is that I forget which series I am reading or which book I have read last, so I lose track and miss when new books come out.  Or when I find out a new book has come out I don't remember where I left off.

I would also like a way to add notes or ratings, and to search my past consumption to help find new series to read (by theme, or by creator, for example).

Phase 1 might be that I can easily search in the app to see where I have left off in a series, so when I find a new book is out I can check to see if I have been reading the series or author, and if so, which ones I have read.

Phase 2 might be that I can open the app and it will proactively search for any new content in ongoing series I am consuming and suggest any new un-read books in those series.  At this stage we might also add a way to add recommendations for series I want to read that I have not started yet.

Phase 3 might have an automation to run that check in the background weekly and notify me when any new content is out in my ongoing series.

### Acquisition

So far I have experimented with consuming my borrowing history from the San Jose Public Library.  We should explore other similar automations, like Amazon order history, Netflix watch history, etc.

I would also like to be able to add using a photo, of the ISBN or cover art, for example.


Even better would be the ability to take a photo of a bookshelf and have it parse and add all the books found there.

We could brainstorm other ways to add ongoing content to make it easy to keep up-to-date.

### Visualization

- A searchable table that allows sorting by series name, author/creator, type, genre, or status (e.g. complete, ongoing, pending)

- widgets for upcoming or new releases, or suggestions of what to read or watch next

## Backlog — open

### Features

- **(Possible) Side series with their own name and numbering** (Crocodile #1, #2 under Dungeon Crawler Carl). Deferred 2026-12-16: just the group for now.
- **Suggested follows, temporary hide.** Dismissing a suggestion already hides it for good (PR #46). Suggestions now live only in Tidy up's collapsible section, so only hiding a suggestion for a while remains.
- **Hardcover series 2b, slice 3: cleanup tools — reshaped by the 2026-12-14 audit** (`docs/audits/2026-12-14-data-and-ui-audit.md`). Drop "apply all Hardcover numbers" (for comics it would write wrong issue-based numbers in bulk), "clear old suggestions" (0 pending) and "rename to Hardcover's name" (four cases; manual rename exists). Keep merge-through-preview as the fix behind "Same number twice" below, and the "Needs review" worklist as a "needs attention" mark on the Series list driven by Tidy's data-gap checks.
- **(Low priority) Find books by theme.** Books have up to six tags in `work.subjects` since 2026-12-22, shown on the book page but not indexed or filterable. The user said on 2026-12-22 that searching by subject is unlikely to be useful to them.
- **Rating sort on the library table.** Sorting is limited to title, author, series, and updated (the `sortCol` map in `app/lib/search.server.ts`). Ratings and notes were unused (0 of 861 entries in 2026-09) because a rating you cannot sort or filter by has nowhere to surface. The star input shipped in UI refresh slice 2; the sort is what's left.
- **Run the app off the laptop, reachable securely from my phone anywhere.** Today it runs on the laptop, and a phone reaches it anywhere through Tailscale while the laptop is on and awake. Wanted: always on, without exposing private data. A cheap home server is an option if it has other uses too; compare it with a small hosted machine, and a private network (e.g. Tailscale) with a public HTTPS address. Has to cover HTTPS, login hardening for anything public, moving the database and backups, and running the scheduled jobs there (the Docker image has no `scripts/` or `tsx`). Raised by the user 2026-12-22. First step 2026-12-24: private access to the laptop with Tailscale (`APP_URL`, `scripts/install-app-agent.sh`, README "Reaching it from your phone anywhere"); still open is a permanent home, once that has been tried for a while.
- **Add books by photograph — remaining slices.** Design: `docs/superpowers/specs/2026-08-13-photo-book-capture-design.md` (slices 1a and 1b are done).
  - **Slice 2 — per-book crops.** Request a bounding box per spine, validate it against the image bounds, and render a CSS crop beside each review row. Split out because boxes are the least reliable part of the extraction and shouldn't gate the feature.
  - **Slice 3 — single-cover fast path.** When extraction yields exactly one book, skip the review list and land on a confirm card.
  - **Later — ISBN barcode capture.** A different technique (digit reading or a barcode library), deliberately not part of the vision work.
- **Movies and TV: history from other services.** Netflix and Prime Video are done. Peacock and Disney+ wait for a file from each: a new one needs a reader like `app/lib/prime.ts`, an entry in `SERVICES` and a page.
- **Multi-user support** — per-user accounts/libraries instead of one shared password gate.
- **(Possible)** show covers in the series page's Hardcover comparison list; the data is already fetched.
- **(Possible, after living with Now polish phase 1)** record book-detail edits (title, author, series, merges) in `library_entry_change`, so Recently changed can tell a series or title change from a status change.
- **(Possible) Fill collection contents from Open Library.** Pre-tick a collection's checklist from an Open Library `table_of_contents` when one exists, for review — worth it once the library has more story collections. Parked from 2b slice 1b.
- **Series problem panel, slice 2: Merge inside the "two books on one entry" panel**, using the work page's merge preview.


### Bugs and tech debt

- **The provider retry ladder runs in full on the first failure of a foreground button press** (`app/providers/http.server.ts`). A timeout and a per-provider cooldown bound the cost and stop it repeating, but the first rate-limited click still pays the full `[2s, 8s, 30s]` ladder. Consider a shortened ladder when the caller is a foreground request.
- **Series page: with a rejected Hardcover token but a cached comparison, the Track mode (Volumes/Issues) toggle is unreachable,** because the Hardcover section hides when the token is rejected. Raised in slice 5b review 2026-12-12.
- **`seriesAuthors` takes only the top 3 authors per series,** so a series with more than three credited authors won't search all of them (`app/lib/releases.server.ts`).
- **Photo capture follow-ups:**
  - **`scanBatch`'s duplicate check is N+1 over a full table scan.** For every candidate of every item, `scanBatch` (`app/lib/scan.server.ts`) calls `findExistingWork`, which falls through to `findWorkByMatchKey` — and that pulls the entire `work × work_creator × creator` join into JS (`app/lib/catalog.server.ts:10`). A 40-book batch with two candidates each is ~80 full-table scans on every load of `/scan/:batchId`. Fine at the current library size; the fix when it bites is to resolve the whole batch's candidates in one pass.
  - **The scan preview leaks one blob URL per pick-and-submit.** `app/routes/_app.scan.tsx` revokes the previous object URL when you choose another photo, but has no unmount cleanup. One small JPEG per scan — worth a `useEffect` cleanup next time that component is open.
  - **The "already in your library" scan row has no rendering coverage.** Its grouping is tested at the loader (`tests/routes.scan-batch.test.ts`), but the unchecked-by-default checkbox and the status badge are verified by nothing, and `FIXTURE_VISION` never produces an owned row. Fix with a fixture that seeds one of its three books into the library before scanning.
- **Library data quality** (as of 2026-12-25):
  - 575 of 1,090 works are in no series, and 76 of 515 series links have no `position`. Many nulls are deliberate (standalones, story collections, unreleased titles, SJPL records missing volume numbers, and Dragaera's Khaavren sub-sequence, which a single `position` column cannot express).
  - 12 works have no creator row at all, which is why the series picker still matches on title as well as author. The tool to fix them exists on the work page; using it is a separate pass.
  - Same-title groups from SJPL-truncated titles need title edits. `Runaways` ×4 was fixed and `Adventure time` ×4 removed on 2026-12-19; four pairs remain.


### Known limits and deliberate choices

Not planned work. Kept so a future change doesn't rediscover them the hard way.

- **No "also in <series>" on the series page's "Not in Hardcover's list" rows** (dropped 2026-12-20). No book was in two series when measured, so it would have shown nothing; add it if a misfile turns up.
- **No Tidy list of followed series without a Hardcover match** (dropped 2026-12-20). After Die and Girl Genius were linked, the only unmatched followed series were the three unlinked on purpose (Baltimore, Black Science, Moon Knight (2016)) and Sea Serpent's Heir, whose Hardcover series lists no books; the list would have been permanent noise.
- **The nav badge undercounts the inbox on purpose, and nothing in the inbox writes `state = 'seen'`.** The `seen`/`seen_all` intents were removed when `/releases` became a triage inbox; `seen` is still produced by "Find missing books" (`checkSeriesNow`). `newReleaseCount` counts only `state = 'new'` English rows, while the inbox shows every `new` and `seen` row (680 vs. 773 when measured), and there's no way to acknowledge the pile without acting on a row.
- **Back to `/releases` after a full page reload elsewhere loses your place.** Open groups live in `sessionStorage`, so a full load renders every group collapsed, opens the remembered ones after hydration, and `<ScrollRestoration>` has already restored against the short page. Client-side Back is unaffected. A fix would move the open set into a cookie; deliberately not built.
- **`/releases` per-row form must not be collapsed into a plain `preventScrollReset` prop.** It submits through `useSubmit` with the clicked button so adds keep scroll position while "Other series…" deliberately opens the book's page at the top.
- **Ignored gaps follow the work, not the fix.** An ignored gap stays hidden even if it is later fixed and broken again, and merging a work or a series (including the automatic duplicate-series merge at startup) moves its series links without carrying their Ignores.
- **Provider cooldown state is per-process and in-memory,** so it doesn't survive a restart and isn't shared with any future worker. Revisit if the release sweep moves out of process.
- **Background release checks:** a server restart mid-run disables Check for up to 10 minutes (until the stale "running" row ages out); one follow taking over 10 minutes (repeated 429 retries) could let a second check start; each dashboard refresh re-runs its full loader.
- **Google Books:** field operators return zero results for API-key requests, so the author search sends a quoted plain phrase and filters by credited author inside the provider; title and ISBN lookups go to Open Library instead. Plain-phrase volume swings unpredictably against Open Library, `maxResults=40` returned `503 backendFailed` on 4 of 7 attempts, and only `429` is retried (`http.server.ts:112`), so a 503 marks the run `degraded`. Google Books is deliberately unpaged.
- **Open Library paging** applies to backlist passes only (`BACKLIST_MAX_PAGES = 5`); the routine sweep deliberately makes one request.
- **Follow model:** `drizzle/0008`'s `CREATE TABLE` has no `IF NOT EXISTS` (drizzle journals applied migrations).
- **Grouped series page:** with no main group (Issues mode on an all-compilation comic) there is no "also" line — `{ main: null, also: null }` is the tested behaviour; rescued hidden rows don't form `duplicate` rows (slice 3's merge territory).
- **Borrow/Buy links show only when you don't have the book yet** (no library entry, or `want_to_read`). Narrower than the series "N unread" badge on purpose; a Buy link for an owned book would be a deliberate change.
- **"Unfinished" for the `/series` badge** (`UNFINISHED_COUNT` in `app/lib/series.server.ts`) is deliberately wider than `seriesProgress`'s `nextUnreadWorkId`, which ignores `in_progress`: one answers "how much is left", the other "what do I read next". `abandoned` and `excluded` count for neither.
- **A wrong future date on Hardcover comes back.** For a want-to-read book with this year's year or none, the routine check of its series re-applies Hardcover's date after you clear it. Books from earlier years are safe. Fixing it needs a stored "it's out" answer.
- Release alerts' contained-story check counts only books marked as collections by hand, not Hardcover-flagged ones.
- **A long run of connected films is only partly checked for new ones.** Films are found through the TMDB collections of the films already in the series, so one in a collection not yet represented has to be added by hand. Without a TMDB token, or for a show not matched at TMDB, the check passes over.
- **No holds or availability from inside the app** (looked into 2026-12-30). No official BiblioCommons API turned up; the known tool signs in with the card number and PIN and uses private endpoints, and the catalogue refuses automated requests.
- **A Borrow search on BiblioCommons leaves out subtitles and volume labels,** so a volume's link can list its siblings too. Libraries word those differently, and a strict search would find nothing.
- **Export leaves out the episode bookmark and episode counts.**
- **The line left by an add or a first follow has no Undo.** Background lookups start writing on the new book or follow at once, and Undo leaves alone whatever has changed since. The line's Open leads to it instead.

### Watch for recurrence

- **Vitest intermittently failing one test with a 5000ms timeout** (last seen 2026-08-19, under concurrent build/Playwright load). If it returns, reproduce on an idle machine first, and check `pmset` for host sleep; raise `testTimeout` in `vite.config.ts` only if load is confirmed, since a longer timeout would mask a real hang.
- **The transient "useContext" toast on first login.** Fixed 2026-08-26 via `optimizeDeps.include`/`exclude` in `vite.config.ts` (Vite's optimizer was forcing a mid-session reload). If it returns, suspect duplicate React: check the network tab for two `?v=` hashes on the react chunks and clear `node_modules/.vite`.
- **Firefox `NS_BINDING_ABORTED` / OpaqueResponseBlocking on `covers.openlibrary.org` images.** `CoverThumb`'s `onError` fallback handles both; revisit only if a cover ever shows a broken-image glyph instead of the icon.

## Backlog — done

Newest first. Details are in the linked spec, the PR, and git history.

- 2026-12-30 — **Library shortcut:** a want-to-read book has a Borrow link in the Library list too, Up next's names the author, and a BiblioCommons library is searched by title and author fields. The hold itself is placed on the library's site.
- 2026-12-29 — **Seasons without a status:** a season's page has a Not watched button, which clears its status, rating, note and dates and can be undone. A show or a series of films is worded Stop following, not Archive. The Netflix and Prime reviews offer Want to watch.
- 2026-12-28 — **Prime Video history:** Import takes Prime's `Viewing History.csv` into a review of its own, beside Netflix's. Prime names episodes without numbering them, so their numbers come from TMDB. In both reviews, something the library has as unfinished can be marked watched. Spec: `docs/superpowers/specs/2026-12-28-prime-history-design.md`.
- 2026-12-28 — **Netflix history:** Import takes Netflix's `ViewingActivity.csv`, drops trailers and moments, matches the rest at TMDB and sorts it into piles to review: probably yours, children's, barely tried, couldn't match. Nothing is added until ticked, and each Add can be undone. A half-watched season comes in as Abandoned with the episode it stopped at, unless you press Pick up again. Imported shows aren't followed or suggested unless asked. Spec: `docs/superpowers/specs/2026-12-27-netflix-history-design.md`.
- 2026-12-27 — **Compare before merging:** each possible duplicate in Tidy up has a Compare link that opens the merge preview for its two books. The scan pages, Add and a creator's backlist name statuses in words.
- 2026-12-26 — **Safer duplicate merging:** near-identical titles have the words that differ marked, in Tidy up and when merging from a book page. The merge preview lists the creators, ISBNs and source ids the kept book ends up with, and says which come from the other. Its search takes part of a word, puts the best matches first and says when there are more.
- 2026-12-26 — **Rows no longer vanish:** on Tidy up, Releases and a filtered Series list, a row you deal with leaves a line in its place saying what happened, with Open and, where possible, Undo. Those actions are now on the Undo page too. Merging two followed series or creators keeps a dismissal made under either.
- 2026-12-26 — **Already have it:** a new book in Releases or Tidy up can be matched to a book in the library, which saves the find's id on that book and clears it, with an hour to undo. A check by author now skips anything whose id is already on a library book, so a merged duplicate stays gone under every follow.
- 2026-12-26 — **Movies and TV, part 4:** the release check asks TMDB about followed shows and series of films. New seasons and films land in Releases, the weekly summary and, once wanted, release-day alerts. A season already listed as announced counts as new until it has a status. A check also updates episode counts.
- 2026-12-26 — **Movies and TV, part 3:** one switch, Books, Movies & TV or Both, for every list, search and count, remembered on each device. A list it leaves empty says what the other side has. Links, phone alerts, Export, Undo and backups ignore it.
- 2026-12-26 — **Film and show search finds short titles:** films and shows are searched apart, exact titles come first, and a year narrows it ("Fog 1988"). TMDB's combined search filled its first page with shows.
- 2026-12-26 — **Movies and TV, part 1:** films and shows are added from TMDB or by hand, each season is an entry in its show's series, and a season being watched keeps the last episode watched. Pages say watched rather than read. Spec: `docs/superpowers/specs/2026-12-26-movies-tv-design.md`.
- 2026-12-26 — **Missed scan rows are settled in place:** a "No match" or set-aside row has its own search, links to your copy if you own the book, and can add it by hand. The row stays put and says what happened.
- 2026-12-26 — **Backup log moved to `data/backup.log`:** it sat beside the snapshots, and in a synced folder it could stop being written without any sign. Re-run `scripts/install-backup-agent.sh` once to switch.
- 2026-12-25 — **Undo:** removing or merging books, series and creators can be undone for an hour, from any page, and puts everything back at the same address. It replaces series merge's own one-slot undo. Spec: `docs/superpowers/specs/2026-12-25-undo-design.md`. Part 1 (books) was #148; part 2 is series and creators.
- 2026-12-25 — **Code and quality audit:** 14 findings, `docs/audits/2026-12-25-code-audit.md`. Fixed: backups that cover 14 days, clearer errors and old lookups cleared (#142); a fast Library page, page titles, labels and the app's own fonts (#143); a wait after repeated wrong passwords and an HTTPS-only login cookie (#144); browser tests on GitHub and faster unit tests (#145); the series page split into parts (#147); a project `CLAUDE.md`, README and roadmap brought up to date.
- 2026-12-24 — **`npm run bounce`:** updates the running app in one command: pulls, installs packages if they changed, backs up before a database change, and rebuilds and restarts only when needed.
- 2026-12-24 — **Book page, Edit view:** an Edit switch (E) turns the page's own text into fields that save when left, each with Undo; it stays on from book to book for 30 minutes or until Done. The old Creators, Series and Details sections are gone. New: remove a book from a series and create a series from here, a full publication date in one box, and Tidy up links that open at the field to fix. A save that fails after leaving the page says so and can be tried again. Part 2 of 4; part 3 is ISBN and editions, tagline, tags, pages and the Hardcover match.
- 2026-12-24 — **Book page, collections:** "What's in it" lists every story with its state and says how many are also in the library; it is changed in the Edit view (type a title, pick a library book, take one off, add one to the library), so a collection in no series can say what it holds. Marking a collection Read also finishes the stories in it, with one Undo. Part 4 of 4; the redesign is complete.
- 2026-12-24 — **Book page, new fields:** the Edit view also takes the tagline, tags, pages, ISBNs with their format, and the Hardcover match (search or paste a link, change, unlink). What the user types is never replaced by a lookup or a merge; an unlinked match is never made again by itself; a wrong match takes what it supplied with it. Part 3 of 4.
- 2026-12-24 — **Book page, reading view and read dates:** facts sit in the margin (under the page on a phone), the cover opens its own panel, long creator and ISBN lists fold, and gaps show only in the edit sections. Finishing a book records today; dates can be a year, month or day, corrected, added to or removed. Adding a book as read no longer claims it was read today. Part 1 of 4 of `docs/superpowers/specs/2026-12-24-book-page-editing-design.md`; next were the Edit view, new fields (ISBN, tagline, tags, pages, Hardcover match), then collection contents.
- 2026-12-24 — **Which collection holds a book:** "Collected in *Side Jobs* · Read" on a contained book's own page and on creator backlist rows, matched there by title and author.
- 2026-12-24 — **Reading order on series pages:** "Next up" skips books that aren't out yet and carries on into the other groups, on the series page and Now alike; "Read up to" is the furthest main book read, not the latest added; a collection listed beside its books isn't counted twice; rows use your own titles; the Contents dialog opens on the main series when the collection sits there; a collection's page lists what's in it.
- 2026-12-24 — **Graphic novels are their own type.** The Library and Series lists filter by it. A series holds works of any type and is shown with the type they share or Mixed, unless the series page sets one. Tidy up asks "Are these graphic novels?" with the likely ones ticked; new books are sorted from the sources' labels and their series. The first sort of an existing library needs `scripts/label-comics-2026-12.ts` once. The roadmap's ISBN and editions item was done with the book page, part 3.
- 2026-12-23 — **Plots on Releases and backlists:** each undecided row shows two lines of plot and a few tags, looked up in the background and saved with the row; adding the book carries the plot over. Backlist rows have "Look up ↗". Spec `docs/superpowers/specs/2026-12-23-release-plots-design.md`.
- 2026-12-22 — **Plots and details on the book page:** plot, tagline, tags, page count and Hardcover's rating, from Hardcover and then Open Library, plus the books either side in the series and what you did with them. `npm run fill-details` fills an existing library; new books are looked up as they are added and gaps are retried daily. An edited plot is never overwritten. Spec `docs/superpowers/specs/2026-12-22-book-details-design.md`.
- 2026-12-22 — **Series suggestions on the creator page:** books in no series are looked up on Hardcover by ISBN, in one request, and offered their series and number; ticked ones are linked, creating the series if needed. Runs after a backlist add, or from "Look up their series".
- 2026-12-22 — **Creator backlist triage:** tick several books and add them as want to read (a status already set is kept); each row starts on `want_to_read`; books with other authors, often anthologies, sit in their own group and name those authors.
- 2026-12-22 — **Renaming to a taken name:** a creator or series rename that is refused (taken or empty name) stays on the page, keeps what was typed, links to the one that has the name and offers to merge into it.
- 2026-12-22 — **Dialog update:** cmdk's Radix packages moved to the 2026-12-07 releases (dialog 1.3.4), which fix overlay taps not closing a dialog on iOS Safari.
- 2026-12-22 — **Phase 3, background checks and phone notifications:** a daily script checks follows and sends, through ntfy, a Sunday summary of new books and an alert the day a want-to-read Unpublished book comes out; books store a full release date (from Hardcover, or typed in Details); Now warns when the runs stop. macOS only until the app is hosted. Spec `docs/superpowers/specs/2026-12-22-release-notifications-design.md`.
- 2026-12-22 — **ISBN handling:** search adds keep an ISBN-10 only when it matches the ISBN-13; add by hand rejects a wrong check digit ("That isn't a valid ISBN — check the digits.") and, when the ISBN is already in the library, stays on the form naming that book with Open that book / Add anyway without the ISBN. Live: 354 mismatched ISBN-10s cleared (list `data/isbn-cleanup-2026-12-22.tsv`). Spec `docs/superpowers/specs/2026-12-22-isbn-handling-design.md`.
- 2026-12-21 — **Collection override:** a "Collection of stories" checkbox in a book's Details overrides Hardcover's compilation flag either way; the series-row toggle works on Hardcover-flagged rows too. Spec `docs/superpowers/specs/2026-12-21-collection-override-design.md`.
- 2026-12-21 — **Scan feedback and waiting scans:** a spinner while a photo is prepared and while it is scanned; photo scans not yet reviewed are listed on Scan and Tidy up ("Scans waiting for review"); "Done with this scan" sets the rest aside. Spec `docs/superpowers/specs/2026-12-21-scan-feedback-design.md`.
- 2026-12-21 — **Series page problem panel:** the comparison list shows number, title and status only; a ▲ on rows that don't line up opens Hardcover vs. your library side by side with fixes (Use #, Keep #, Yes same book, Not this book, Pair with…, It's fine, Remove); books Hardcover doesn't list sit in the list at your number; Tidy badges are grey at 0. Spec `docs/superpowers/specs/2026-12-21-series-page-problem-panel-design.md`.
- 2026-12-20 — **Missing number, Unpublished fixes:** Tidy's data gaps list followed series with a missing number (1, 2, _, 4; main books only), one row per series with an Ignore that holds until another number goes missing; without a Hardcover date an Unpublished book now waits until its year is over; re-marking a book Unpublished clears its Newly published notice; errors in the Unpublished step are logged. Spec `docs/superpowers/specs/2026-12-20-missing-number-and-unpublished-fixes-design.md`.
- 2026-12-20 — **Add by hand, Added from, Look up, creator Add:** the Add page has a "Can't find it? Add it by hand" form (title, authors, year, ISBN, status, series and number; an ISBN already in the library opens that book); the book page says "Added <date> from the library import / a photo scan / following <series> / by hand" and hides an empty Editions & history; release rows have a visible "Look up ↗"; a creator follow's releases offer "Add" and "Other series…". Spec `docs/superpowers/specs/2026-12-20-add-by-hand-and-small-items-design.md`.
- 2026-12-20 — **Die and Girl Genius linked to Hardcover (live):** Die to series 6554, Girl Genius to "Girl Genius Novels" (2825), not the comics series.
- 2026-12-20 — **Same number twice:** Tidy's data gaps list series with two books at one number (same kind; no kind counts as main), linking to the series and both books, with an Ignore that holds until another book joins that number. Fixes use the existing Set number and Merge. Spec `docs/superpowers/specs/2026-12-20-same-number-twice-design.md`.
- 2026-12-20 — **Hellblazer sorted out (live):** *Good Intentions* (Vol. 14) to #16 with *Hard Time* and *Freezes Over* removed; every Hellblazer book's note says which issues it collects; 11 reprint volumes added as want-to-read to fill the issue gaps. Vols. 6 *Bloodlines*, 10 *In the Line of Fire* and 18 *The Gift* aren't in Hardcover or Open Library.
- 2026-12-19 — **Single issues in a Volumes series:** Hardcover entries titled like single issues ("Crowded #3") leave a Volumes series' list, shown under hidden as "single issue" (put-back still works), so they no longer count toward numbering, progress, Next up, Up next, Add all or new releases; in those series a volume takes the number in its title, else its place in Hardcover's order (Crowded 1, 2; Crossed +100 1, 2, 3; Alex + Ada 1, 2, 3). Spec `docs/superpowers/specs/2026-12-19-single-issues-design.md`.
- 2026-12-19 — **Audit data fixes (live, backups in `data/`):** Crowded's six issue records removed; Runaways rebuilt as Vols. 1–11 from its issue records and the import-folded "Runaways" records; Bitch Planet Vols. 1–2 and *Triple Feature* sorted out; *The Losers Book One* merged; *The Impossible Fortune* out of We Solve Murders; Hellblazer *Good Intentions* #14 and Crossed +100 Vol. 3 #3. Then 32 children's and YA series (130 books, someone else's reading from the library import) removed, keeping *The Graveyard Book (Graphic Novel)*. Library: 947 books, 71 series. Audit `docs/audits/2026-12-14-data-and-ui-audit.md`.
- 2026-12-18 — **Reading priority:** each library book has a priority (High, Low, Snoozed, or none) set on its page, from an Up next row's menu, or filtered in the Library; Up next orders High, then just-released books, then the usual series order, then Low, leaves Snoozed out, can show books with no series, and reveals past 5 with Show all. Spec `docs/superpowers/specs/2026-12-18-reading-priority-design.md`.
- 2026-12-18 — **Unpublished books:** a book can be marked Unpublished (or gets it from a future year); it leaves Tidy's No year list, waits under "Waiting to be published", and returns under "Newly published" when Hardcover shows a past release date or its own year arrives (PR #105, #106). Spec `docs/superpowers/specs/2026-12-17-unpublished-books-design.md`.
- 2026-12-16 — **Series book kinds:** each book's place in a series can be marked Main series, Side story, Short story or novella, or Other book in this world, from the series page or Tidy up; the series page groups by kind, and Tidy up's "Possible duplicates" gets a "Not a duplicate" button. Spec: `docs/superpowers/specs/2026-12-16-series-book-kinds-design.md`.
- 2026-12-13 — **Data gaps by media type:** only books count as missing creators, in Tidy up and on the book page; the no-year list is titled "No year" and tags movies and shows. Spec: `docs/superpowers/specs/2026-12-13-media-type-gaps-design.md`.
- 2026-12-13 — **Tech-debt batch:** the book page's creator, series and merge searches (and picking a merge result) keep the scroll position; a failed ⌘K search says "Search failed. Try again." instead of breaking; the Docker image ships the `sqlite3` CLI so the README's backup command works, checked in CI.
- 2026-12-12 — **UI refresh slice 6, ⌘K search:** ⌘K / Ctrl+K (and the sidebar box or phone Search tab) opens a palette that jumps to books, series and creators by name and runs Add book, Scan, Import, Export and Tidy up; built on cmdk (PR #96).
- 2026-12-12 — **UI refresh slice 5b, Series page:** "Manage series" becomes a title-row ⋯ menu (Archive/Resume, Find missing books, Rename…, Merge…, Delete…), with Follow as the one visible action; Hardcover and Books edit in place behind a quiet Edit; a pending undo shows without opening anything (PR #95).
- 2026-12-12 — **UI refresh slice 5a, Library and Follows:** Library is just the filters and the table; Follows folds into the Followed filters on Series and Creators (`/follows` redirects); Series rows show an "N new" badge and a ⋯ menu with Follow, Archive or Resume watching (PR #94).
- 2026-12-11 — **UI refresh slice 4, Tidy up:** `/tidy` with possible duplicates, new releases, suggested follows and data gaps (each gap has a persistent Ignore); Tidy up with its open-item count replaces Releases in the nav (PR #93).
- 2026-12-11 — **A write during a backup no longer fails that night's run:** the counts and the copy are taken inside one read transaction on the source.
- 2026-11-27 — **Covers:** Change cover (upload or link) and Remove my cover on the book page; Hardcover covers carried into Up next and Hardcover-added books, with a one-off backfill (PR #84, #85). `docs/superpowers/specs/2026-11-27-covers-design.md`
- 2026-11-27 — **Now polish, phase 1:** Up next rows lead with the next book's cover; Recently changed says what changed, from `library_entry_change` triggers (PR #83). `docs/superpowers/specs/2026-11-27-now-polish-design.md`
- 2026-11-22 — **UI refresh slice 3, Now:** `/` is the Now page, library moved to `/library`; resolves the "recent activity widget" idea (PR #82).
- 2026-11-21 — **UI refresh slice 2, book page:** in-place status, star rating and note; per-section Edit; ⋯ menu; links to Wikipedia, Goodreads, Borrow and Buy (PR #81).
- 2026-11-21 — **UI refresh slice 1, foundation:** Paper look, sidebar and phone tab bar; Import/Export/Scan/Log out moved to an overflow menu (PR #80). Resolves the UX/UI refresh brainstorm request and the Import/Export placement item. `docs/superpowers/specs/2026-11-21-ui-ux-refresh-design.md`
- 2026-11-21 — **Dropped:** a background image of a library (replaced by the Paper style).
- 2026-11-20 — **Hardcover 2b slice 2-2, acting in bulk:** status from the row menu, "Mark read up to here", "Add all missing as…" (PR #79). `docs/superpowers/specs/2026-11-20-hardcover-series-2b-slice-2-2-design.md`
- 2026-11-11 — **Hardcover 2b slice 2-1, declutter:** one title per row, ⋯ row menu, dismissed rows collapsed, one Manage series panel (PR #75, Contents dialog follow-up PR #76). `docs/superpowers/specs/2026-11-11-hardcover-series-2b-slice-2-1-design.md`
- 2026-11-09 — **Hardcover 2b slice 1b, collection contents and placeholders** (PR #74). `docs/superpowers/specs/2026-11-08-hardcover-series-2b-slice-1b-design.md`
- 2026-11-07 — **Hardcover 2b slice 1a, grouped series page** (PR #73). `docs/superpowers/specs/2026-11-05-hardcover-series-2b-design.md`
- 2026-11-05 — **Dashboard warns when the nightly backup fails or goes stale** (PR #72).
- 2026-11-03 — **Release checks run in the background** with progress and failure details (PR #71).
- 2026-11-01 — **Library maintenance slice 1:** Remove and Merge on the work page; every merge combines library entries (PR #67). `docs/superpowers/specs/2026-11-01-library-maintenance-remove-merge-design.md`
- 2026-10-31 — **Hardcover 2a, series comparison** (PR #66). `docs/superpowers/specs/2026-10-31-hardcover-series-compare-design.md`
- 2026-10-25 — **Hardcover series source, slice 1** (PR #65). `docs/superpowers/specs/2026-10-25-hardcover-series-source-design.md`
- 2026-10-23 — **Research: series-metadata sources and a better Google Books path** — Hardcover matched 26 of 26 followed series. `docs/superpowers/research/2026-10-23-metadata-sources.md`
- 2026-10-22 — **The Releases page keeps your place** across adds and dismisses; groups are collapsible.
- 2026-10-19 — **Automated nightly backups** (`npm run backup`, launchd agent, 14 daily + 12 monthly).
- 2026-10-11 — **A follow whose check keeps failing no longer re-triggers a sweep every 10 minutes:** background sweeps wait an hour after any finished run (PR #58). The follow is deliberately left stale rather than marked checked, so it is retried hourly instead of waiting seven days.
- 2026-10-11 — **Google Books returned zero results for every query** — fixed with plain-phrase author search.
- 2026-10-11 — **`/series` shows an "N unread" badge** on active follows with unfinished books.
- 2026-10-11 — **Borrow and Buy links on unread works.**
- 2026-10-09 — **Open Library backlist paging** (a prolific author's backlist was silently cut at 100).
- 2026-09-29 — **Follow model and recency:** series follows only contribute recent books; author follows (slice 2) and the backlist workspace on `/creators/:id` (slice 3). Resolves the "add creator/author follows" item. `docs/superpowers/specs/2026-09-29-follow-model-and-recency-design.md`
- 2026-09-26 — **Duplicate creator pairs merged** via `scripts/merge-dupcreators-2026-09.ts`.
- 2026-09-14 — **Releases became a triage inbox** instead of a filtered list. `docs/superpowers/specs/2026-09-13-release-triage-inbox-design.md`
- 2026-09-13 — **Follow states simplified** to active/archived, with dismissals in `follow_suppression` (PR #46). `docs/superpowers/specs/2026-09-12-follow-state-model-design.md`
- 2026-09 — **Creators are first-class:** index, detail page, per-work role editing, and merge (PR #50–#52); release matching no longer keys off `work_creator.role`. `docs/superpowers/specs/2026-09-12-creators-first-class-design.md`
- 2026-09-06 — **Three known duplicate works merged** (Locke & Key Vol. 6, *Cursor's Fury*, *First Lord's Fury*).
- 2026-08-26 — **Transient "useContext" toast on first login fixed** (Vite optimizer reload).
- 2026-08-16 — **Add books by photograph, slices 1a and 1b:** scanning pipeline and `/scan` capture/review UI (PR #31).

## Non-Functional

- persistance, the data should be able to be backed up and available from laptop or phone
- security, the data should be private while the project can be public.  I would like to eventually share this project with others to track their own media use
