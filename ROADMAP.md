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

## Backlog

### Add books by photograph

Designed in `docs/superpowers/specs/2026-08-13-photo-book-capture-design.md`. A photo becomes an
import batch: extracted books resolve against the existing providers and are reviewed before
anything enters the library. Introduces a paid dependency (the Anthropic API) — photos are sent
there, and a scan costs single-digit cents.

- **Slice 1a — the scanning pipeline.** Vision extraction with structured output, the pricing/estimation module, config (`ANTHROPIC_API_KEY`, `VISION_MODEL`, `FIXTURE_VISION`), migration for the batch image columns, `resolvePhotoRecord`, `processBatch` source dispatch, `attachWork` parameterisation, and `scan.server.ts` with cost recording and the spend total. Classifies all six failure conditions as a discriminated `VisionError`. Ships no user-visible change — it puts the new paid dependency behind unit tests before any UI rests on it.
- **Slice 1b — the capture and review UI.** `/scan` capture page (file input with `capture="environment"`, so no TLS needed on the LAN), browser-side resize to 2576px, model picker (env default + per-scan override), cost estimate range and running total, batch review at `/scan/:batchId` with per-book status, bulk add, the six error messages, and the README note that photos are sent to the Anthropic API. Works for one cover or forty spines. Carried over from 1a's review, since 1b reworks this surface anyway: `/import/:batchId`'s `skip` and `retry` intents take an unscoped `itemId`, so a POST to any batch URL can skip or reset any item (no library write, and the same defect class already closed on `resolve`); and the action guards only `resolve` against photo batches, relying on `processBatch`'s own `!isPhoto` gate in another file rather than being self-contained — hoisting the guard above the intent chain would fix both.
- **Slice 2 — per-book crops.** Request a bounding box per spine, validate it against the image bounds, and render a CSS crop beside each review row. Split out because boxes are the least reliable part of the extraction and shouldn't gate the feature.
- **Slice 3 — single-cover fast path.** When extraction yields exactly one book, skip the review list and land on a confirm card.
- **Resolve a no-match row without leaving the list.** Today a "No match" row links out to `/add?q=…`, which is a hand-off, not a resolution: `/add` never touches `import_item`, so adding the book there leaves the scan row saying "No match" forever and the list can never be worked to completion. Slice 1b opens that link in a new tab so the review list keeps its ticked boxes, but the incoherence stands. The fix is to search providers from inside the row (a fetcher against the same `searchWorks` path `/add` uses) and resolve the item in place, like every other row. Found while testing 1b on a phone; the 1b design specified the link without asking what happens on the way back.
- **`scanBatch`'s duplicate check is N+1 over a full table scan.** For every candidate of every item, `scanBatch` (`app/lib/scan.server.ts`) calls `findExistingWork`, which falls through to `findWorkByMatchKey` — and that pulls the entire `work × work_creator × creator` join into JS and scans it in a loop (`app/lib/catalog.server.ts:10`). Freshly-resolved candidates aren't in `external_id` yet, so most calls reach that scan. A 40-book batch with two candidates each is ~80 full-table scans, plus a `library_entry` select apiece, on every load of `/scan/:batchId`. Only the loader is affected — slice 1b's final review already removed the action's call. Fine at the current library size; the fix when it bites is to resolve the whole batch's candidates in one pass rather than per candidate.
- **The scan preview leaks one blob URL per pick-and-submit.** `app/routes/_app.scan.tsx` revokes the previous object URL when you choose another photo, but there is no unmount cleanup, so the last preview's URL survives the navigation to `/scan/:batchId` and is only reclaimed when the tab closes. One small JPEG per scan — worth a `useEffect` cleanup next time that component is open.
- **The "already in your library" row has no rendering coverage.** Its *grouping* is tested at the loader (`tests/routes.scan-batch.test.ts`), but the two things a user actually sees — the checkbox defaulting to unchecked, and the status badge — are verified by nothing. `e2e/scan.spec.ts` cannot reach it either: `FIXTURE_VISION` returns three fixed books that resolve to `ready`/`ready`/`no_match`, never an owned row. Fixing it means either a fixture that can produce an owned row (seed one of the three into the library before scanning) or the component-test setup this project has deliberately gone without.
- **Later — ISBN barcode capture.** A different technique (digit reading or a barcode library) and deliberately not part of the vision work.

### Other

- Add a way to add or edit a book's cover image
- Import and Export are lower priority — move them to the right side of their toolbar, or under an admin/overflow menu
- Allow suggested follows to be collapsed or temporarily hidden when not wanted
- Add creator/author follows (not just series follows), so new work by a followed author surfaces regardless of series grouping
- Release detection still doesn't support movie/TV series at all, since matching relies on shared-author overlap (no metadata provider for movies/TV is wired up yet — a separate addition, e.g. TMDB).
- Add a way to set or edit a work's author/creator. Creators are display-only today (`app/routes/_app.works.$id.tsx` renders them as joined text; there is no add/edit action), yet the `creator`/`work_creator` tables already carry a `role` column. 14 works in the library have no creator row at all (Hellboy, Transmetropolitan, the Lord of the Rings films), which is exactly why the series picker has to match on title as well as author.
- Multi-user support — per-user accounts/libraries instead of one shared password gate
- Undo for destructive actions on books/series (series-merge already has a one-slot undo; deleting/removing works or series should get the same safety net). Now more pointed: delete-series and merge-duplicate-works both ship without undo too, and duplicate-work merge suggestions can look confusingly similar (e.g. "Kill Bill: Volume 1" vs "Volume 2") with no visual emphasis on what differs, making a misclick easy to make and impossible to undo.
- **Vitest intermittently fails one test of 465 with a 5000ms timeout, a different test each time.** Observed 4× on 2026-08-19, always while a production build or the Playwright suite was running concurrently on the same machine; two full runs under no load were 465/465. `tests/routes.scan.test.ts` was the file in three of the four, but the failing *test* differed each time, which points at the default 5s `testTimeout` being tight under CPU contention rather than at any one test. Not caused by the e2e production-build change — Vitest collects exactly the 37 files in `tests/` and loads none of the files that change touched. Before treating this as a real defect, reproduce it on an idle machine; if it only appears under load, the fix is a longer `testTimeout` in `vite.config.ts`, not a code change. Raising the timeout to mask a genuine hang would be the wrong call, so establish which it is first.
- **The transient "useContext" error toast now has a likely cause: two React copies from a stale Vite dep-optimizer cache.** Seen on the very first login of a browser session, self-resolving in under a second and never recurring on subsequent logins. Reproduced on 2026-08-16 during the Dependabot bumps — the first `npm run e2e` after an `npm ci` logged `TypeError: Cannot read properties of null (reading 'useContext')` at `useResolvedPath` inside `NavLinkWithRef`, falling into `RenderErrorBoundary`. The tell is in the request URLs: `react.js?v=e61e96eb` alongside `react-dom_client.js?v=60c9164e` — two different `?v=` hashes, so two React instances were live at once and the second one's dispatcher was null. A clean re-run was silent. That fits the symptoms exactly (Vite re-optimizes, forces a reload, the error vanishes) and it is dev-only: production builds don't run the dep optimizer, which is why the Docker smoke test has never seen it. Not proven to be the same thing the user hit, since this instance followed a dependency change rather than a plain login. **If it happens again**: check whether a `git pull`/`npm install` happened recently, and look in the network tab for two `?v=` hashes on the react chunks. If so, `rm -rf node_modules/.vite` clears it and this is a dev-environment artifact, not a shipped bug. The e2e suite no longer runs the dep optimizer at all (it serves a production build as of 2026-08-19), so this can no longer originate there — but `npm run dev` still optimizes, so a manual browsing session can still hit it. **Update 2026-08-26:** the *forced-reload* half of this theory is now confirmed, not inferred. Debugging a photo-capture report showed Vite's client dep scanner following imports through `*.server.ts` and pre-bundling server-only packages for the browser; `@anthropic-ai/sdk` is reachable only via `/scan`, so it was discovered mid-session and `optimized dependencies changed. reloading` wiped the page. Measured on a cold `node_modules/.vite`: 1 full document reload before, 0 after adding `optimizeDeps.exclude` to `vite.config.ts`. That does not prove the two-React-copies half, which is a different symptom, but the optimizer now re-runs far less often — so if this toast stops appearing after 2026-08-26, the two were probably the same family.
- (Investigated, likely not a real bug) Firefox's console shows `NS_BINDING_ABORTED` and "blocked by OpaqueResponseBlocking" for some `covers.openlibrary.org` cover-image requests. `CoverThumb`'s `onError` fallback (added in the visual design pass) already handles both failure modes — confirmed by testing with aborted image requests directly — so covers that fail to load should already show the book/media-type icon instead of a broken image. Revisit only if a cover is ever seen showing an actual broken-image glyph instead of the icon fallback.
- The `release` table's global `unique(provider, provider_ref)`: a candidate dismissed under one series can never be offered under another sharing that author. Real fix is a migration to `unique(follow_id, provider, provider_ref)`.
- The provider retry ladder still runs in full on the first failure of a foreground button press (`app/providers/http.server.ts`). A timeout and a per-provider cooldown now bound the cost and stop it repeating, but the first rate-limited click still pays the full `[2s, 8s, 30s]` ladder. Consider a shortened ladder when the caller is a foreground request.
- Neither provider paginates: Open Library `limit=100` still truncates authors with more matches (Steven Brust has 112), and Google Books caps at 40 per request. A prolific author's backlist is silently incomplete.
- A follow whose check keeps failing is never marked checked, so it stays permanently stale and the dashboard re-triggers a background sweep every 10 minutes. Consider recording the attempt regardless of outcome.
- Provider cooldown state is per-process and in-memory, so it does not survive a restart and is not shared between the web process and any future worker. Fine for a single-user single-process app; revisit if the release sweep ever moves out of process.

## Non-Functional

- persistance, the data should be able to be backed up and available from laptop or phone
- security, the data should be private while the project can be public.  I would like to eventually share this project with others to track their own media use