# Covers: Hardcover covers and cover editing — design

Date: 2026-11-27. This is phase 2 of the Now polish (`2026-11-27-now-polish-design.md`, PR #83), and it resolves the ROADMAP item "Add a way to add or edit a book's cover image".

## Why

Books go without a cover in two ways:

1. **Books added from Hardcover never get one.**
   - "Add to want to read" on Up next, the series page's add-missing and bulk adds all create the book from Hardcover's series list.
   - That list has no ISBN, so the ISBN-based cover lookups never run.
   - In Up next, a next book that only Hardcover knows about also shows a blank placeholder.
2. **No source has a cover, or the found one is wrong or illegible.**
   - The user wants to fix these by hand, by uploading an image or pasting a link. Both are wanted.

## Goals

- **The Hardcover series fetch also returns each book's cover image URL.**
  - Up next shows it for books that only Hardcover lists.
  - Adding a book from Hardcover saves that cover on the new book.
- **A one-off backfill script** gives existing books that are linked to Hardcover and have no cover at all their Hardcover cover.
  - It is run once by hand after this ships.
  - It stays in `scripts/` as a record of what was run, the project's convention for one-off data scripts. It is not made re-runnable, and the running app has no code path for it.
- **"Change cover" on the book page** accepts an uploaded image or an image link.
  - The user's cover always wins.
  - "Remove" drops the user's cover and falls back to the found one.
- **Display order everywhere a cover shows:**
  1. the user's cover;
  2. a cover from the book's editions (the existing ISBN-lookup covers);
  3. the Hardcover cover.

## Non-goals

- Covers in the series page's Hardcover comparison list. The data will be there; showing it is a later choice.
- Picking from several candidate covers.
- Cropping or editing images.
- Refilling every followed series' Hardcover data right after the update. The user accepts the dip (below).

## Anti-goals

- **Unused code in the running app.** The backfill lives only in its script.
- **A user-chosen cover silently replaced** by any automatic source.
- **An uploaded cover missing from the nightly backup.**

## Constraints

- **Hardcover's limits:** 60 requests/minute, burst 10, 5,000/day, and the API is beta. The backfill batches its books into a few requests, not one per series.
- **One-time dip:**
  - Hardcover responses are cached under a hash of the exact request body.
  - Changing the series-members query means every cached series misses until it is fetched again (daily expiry, visiting the series, or the release check).
  - Until then, Up next uses library-only progress for that series, and Hardcover-only rows drop out.
  - The user accepted this; it heals within about a day.
- **Server-side image handling:** there is no server image library. Uploads are resized in the browser to JPEG first, as the scan page does (`resizeToJpeg` in `app/routes/_app.scan.tsx`), and the server caps the size.

## Approaches considered

**Getting Hardcover covers.**

- **Picked: add the image to the series-members query.** One source then serves Up next, add-time covers and the backfill's logic, plus any later series-page covers. The cost is the one-time dip.
- **Rejected: a separate covers-only request for Up next's Hardcover-only books.** It has no dip, but it doesn't help books added from Hardcover, which are the main source of missing covers.

**Where covers live.**

- **Picked: a cover on the book itself, plus the source it came from.** The source is one of upload, link or hardcover.
- **Rejected: storing the user's cover as an extra edition.** Editions are real printings with ISBNs; a fake one would distort merges and the edition count on the book page.

**Where uploads are stored.**

- **Picked (my call): in the database, as the resized JPEG.** The nightly backup copies only the database file, so an upload is backed up with no extra work. Merges and removals need no file cleanup.
  - Size: a cover resized to at most 1000px on its long edge is roughly 100–200 KB, so a few hundred uploads add tens of MB.
- **Rejected: files on disk, like scan photos under `SCANS_DIR`.** That folder isn't in the backup.

**The backfill.**

- **Picked: a one-off script in `scripts/`,** following `backfill-release-language.ts`. It logs what it did, asserts loudly on unexpected state, and is kept as a record.
- **Rejected: a startup job in the app.** That would leave a dead code path in the running system.

## Design

- **Data:**
  - `work` gains `cover_url` and `cover_source` (`'upload' | 'link'`, nullable) for the user's cover, and `hardcover_cover_url` for Hardcover's, in its own slot so removing the user's cover falls back to it (changed after the final review).
  - A new `work_cover_image` table holds upload bytes: `work_id` (primary key, references work), `mime`, `bytes` (blob), `created_at`.
  - For an upload, `cover_url` is the app's own route, e.g. `/covers/<workId>?v=<n>`, with a version so browsers refetch after a change.
- **One display rule,** in one SQL expression or helper used by every query that shows a cover today (`readingNow`, `nextUpWidget`, `seriesProgress`, search, the book page, the library table):
  - if `cover_source` is upload or link, use `work.cover_url`;
  - otherwise use the first edition cover;
  - otherwise, if `cover_source` is hardcover, use `work.cover_url`.
- **Hardcover:**
  - The series-members query also selects the book's image URL; the builder verifies the field name against the live API.
  - `SeriesMember` gains `coverUrl`.
  - Up next's Hardcover-only rows use it.
  - `addMemberNow` sets `cover_url` and `cover_source = 'hardcover'` on the work when the work has no cover yet.
- **Cover route:** `GET /covers/:workId` serves the stored bytes to a signed-in session, like `scans.$batchId.tsx`. It's outside the `_app` layout, with cache headers that are safe given the version parameter.
- **Book page:**
  - "Change cover" opens a small form with a file picker and a URL field.
    - An upload is resized in the browser to JPEG, at most 1000px on the long edge, and posted with an intent.
    - A link must be http(s). It is saved as-is and hotlinked, like found covers today.
  - "Remove" appears only when the user's cover is set.
  - The existing orange "No cover" flag stays for books with nothing at all.
- **Merge and remove:**
  - Removing a work deletes its stored image.
  - On merge, the kept work keeps its own user cover. If it has none, it takes the dropped work's user cover, upload included. Hardcover covers follow the same rule after user covers.
- **Backfill script:** `scripts/backfill-hardcover-covers-2026-11.ts`.
  - It selects works with a Hardcover work link, no edition cover and no `cover_url`.
  - It queries Hardcover for those book ids in batches, using `books(where: {id: {_in: …}})` with the image field, spaced under the limits.
  - It sets `cover_url` and `cover_source = 'hardcover'`, then prints a count and each title it updated or found no image for.
  - It is run once by hand against the real database after deploy. The PR says so.

## Settled after the builder check

- **Cache miss is real.** The Hardcover cache key hashes the whole POST body, query text included (`cachedPostJson`, `app/providers/http.server.ts:187`). Changing the query does miss every old entry. `SeriesMember.coverUrl` is still optional (`string | null | undefined`), so any old-shaped payload parses.
- **Which screens use the display rule:** the ones that show a stored book's cover today:
  - `dashboard.server.ts` (`readingNow`, `nextUpWidget`);
  - `series.server.ts`'s progress query;
  - `search.server.ts` (the library table);
  - the book page's `editions.find`.
  - The Add and Scan pages show provider candidates, not stored books, and are out of scope.
- **Backfill selection:**
  - works with an `external_id` row where `entity_type = 'work'` and `provider = 'hardcover'`;
  - no edition with a non-null `cover_url`;
  - `work.cover_url IS NULL`.
  - The Hardcover book id is that row's `value`.
- **(My call) "Remove" names the cover.** The control is labelled "Remove my cover" so it can't be confused with removing the book. It only clears a user cover.
  - There is no state that hides an automatic cover: a wrong found cover is fixed by setting your own.
  - Revisit if a book ever needs a deliberate blank.
- **(My call) Add-time Hardcover cover:** set only when `work.cover_url IS NULL`. The display rule already ranks any edition cover above it, so there is no extra edition check.
- **(My call) Merge:**
  - A user cover beats a Hardcover cover: the kept work's own user cover wins, then the dropped work's user cover (upload bytes moved over).
  - A Hardcover cover only fills a kept work with no `cover_url`.
- **(My call) Upload version:** `v` is `Date.now()` at save, written into `cover_url` with each upload.
- **(My call) Cover route:** any signed-in session, `Cache-Control: private, max-age=31536000, immutable` (the URL changes on every new upload).

## Left to the builder

- The exact Hardcover image field. Check the live schema first: `image { url }` is expected, and `cached_image` is an alternative.
- The upload size cap on the server (the scan page uses 8 MB before resizing; a cover can be far smaller).
- Copy and layout of the Change cover form, using existing Paper classes and dark variants.
- **Tests:**
  - display precedence;
  - add-time cover;
  - upload and link save and remove;
  - the cover route's auth;
  - merge and remove behaviour;
  - the Up next Hardcover cover;
  - a render test for the book page controls.
- The backfill script gets no automated tests, by the project's convention for one-off scripts. Dry-run it on a copy of the database before the real run.
