# Photo capture — Slice 1b: the capture and review UI

Date: 2026-08-15
Refines Slice 1b of `docs/superpowers/specs/2026-08-13-photo-book-capture-design.md`, whose
decisions all still hold. Slice 1a shipped in PR #30: a photograph already becomes an `import_batch`
resolved through the providers, with typed failures, cost recording and a spend total. Nothing is
reachable from a browser. This slice builds the two screens that make it usable, and closes the two
review findings 1a carried forward.

## Problem

The pipeline works and has no door. `/scan` and `/scan/:batchId` have to answer two questions, for
forty spines at a time, on a phone held in one hand: *is this the right book*, and *do I want it*.
The parent design fixed the structure of both screens. What it left open is how they behave — where
they are reached from, what happens during a paid multi-second call, how a wrong match is caught,
and what a book you already own does to the list.

## Decisions

**Scanning is reached from `/add`, not from the nav.** `/add` already links sideways to
`/series/new`; a "Scan a shelf" link beside it costs one tap and keeps `AppShell` at six items,
which already wrap on a narrow screen.

**The scan blocks the request.** There is no job runner in this project — release checks and
`processBatch` already run inline — and adding one for this would make a failed scan into a batch
with no books. `useNavigation` disables the submit button and shows "Scanning…". That disabled
button is the only thing between a double-tap and a double charge, so it is load-bearing.

**Estimates appear only after a photo is chosen.** Token count depends on the resized dimensions, so
each model's price reads `—` until the browser has produced the blob. A nominal figure up front
would be a number the user could act on and we could not honour.

**A wrong match is caught by its cover.** Review rows carry the matched cover through the existing
`CoverThumb`, above the spine text the model read. You photographed those spines minutes ago;
comparing artwork is faster than comparing strings, and it is the only verification the screen has.

**The list is grouped by state, not by shelf order.** Rows needing a decision come first. A 40-book
scan where 3 rows are ambiguous should show those 3 without scrolling. This mirrors
`/import/:batchId`'s grouping, which exists for the same reason.

**A book already in the library is flagged and unchecked.** Scanning your own shelf hits this
constantly. `ingestCandidate`'s three lookups (`findByExternalId`, `findByIsbns`,
`findWorkByMatchKey`) run read-only in the loader, so the row can say "Already in your library —
read" before you add anything. Unchecked by default means re-scanning the same shelf adds nothing;
ticking a row deliberately still logs a re-read, which is the honest reading of that gesture.

**A spine that resolved to nothing gets a search link, not a retry.** The row links to
`/add?q=<title>&author=<author>`, reusing the page that already searches providers and adds with a
status. Retry appears only when `unavailableProviders` is set — the condition `/import/:batchId`
already uses — because re-running a clean miss misses identically.

**Adding keeps you on the batch.** Added rows move to an "Added" group with links to each work, and
the rest of the list survives for a second pass. Redirecting to the library would abandon every row
you did not add.

**The scanned photo is viewable.** 1a stores it at `scansDir()/<batchId>.jpg`, outside `public/`, so
a small authed resource route serves it. Slice 2's per-book crops need that route anyway.

*Accepted cost:* `/scan` requires JavaScript, and is the only page in this app that does. The resize
happens in the browser by design (parent spec), so there is no meaningful no-JS path short of
decoding JPEG dimensions server-side — a dependency for one number. The obligation this creates is
that the failure must be **explained, never blank**: see "No-JavaScript state" below.

## Design

### Routes

| File | Route | Responsibility |
|---|---|---|
| `app/routes/_app.scan.tsx` | `/scan` | Capture, model choice, estimate, running total, six error states |
| `app/routes/_app.scan_.$batchId.tsx` | `/scan/:batchId` | Grouped review list, one bulk add |
| `app/routes/scans.$batchId.tsx` | `/scans/:batchId` | Serves the batch image as `image/jpeg` behind `requireAuth`; outside the `_app` layout, so no shell |

`app/routes/_app.add.tsx` gains the "Scan a shelf" link. `AppShell.tsx` is untouched. No new
component primitives: `CoverThumb`, `Select`, `Button`, `Badge`, `PageHeader` and `EmptyState`
cover the whole surface.

`README.md` gains the note the parent spec requires: scanning sends photographs to the Anthropic
API, a scan costs single-digit cents, and `ANTHROPIC_API_KEY` / `VISION_MODEL` configure it.

### `/scan` — capture

Loader returns `anthropicApiKey() !== undefined`, `defaultVisionModel()`, `VISION_MODELS` with their
`PRICES`, and `totalVisionSpend(db)`.

The page renders, top to bottom: the chosen photo as a thumbnail with its dimensions and byte size; a
radio group of the three models, each showing its own estimate range; a status `<select>` defaulting
to `read`; the submit button; the line stating photos are sent to the Anthropic API; and the running
total ("$1.24 across 31 scans since 12 Jul").

Client script, on `change` of `<input type="file" accept="image/*" capture="environment">`:

1. Draws the image to a `<canvas>` at 2576px on the long edge.
2. Exports JPEG at quality 0.85 and keeps the `Blob`.
3. Writes `width`/`height` into hidden inputs.
4. Computes `estimateCost(width, height, model)` for all three models and renders each with
   `formatUsd`, replacing the `—`.
5. Enables the submit button.

Submission is `multipart/form-data`: the resized blob, its dimensions, the model, and the default
status. The action:

- rejects a body over 8 MB;
- rejects a model failing `isVisionModel`;
- calls `extractBooks`;
- on **zero books**, records usage (you were charged) with no batch id, creates no batch, and
  returns advice about lighting and angle;
- otherwise calls `createBatchFromPhoto`, then `recordVisionUsage` with the new batch id, then
  `processBatch`, then redirects to `/scan/:batchId?status=<chosen>`.

The order matters: the batch is created before usage is recorded so the run can name it.

The status chosen here is a **default for the review screen, not a stored fact**. No item carries a
library status until it is added, and 1a's schema has nowhere to put one, so the choice rides the
redirect as a query parameter. `/scan/:batchId` validates it with `isLibraryStatus` and falls back
to `read`, which also makes a hand-typed or stale URL harmless.

### No-JavaScript state

The submit button renders `disabled` from the server and is enabled only by the resize script, so a
scriptless browser can never post a bodyless scan. Alongside it, a `<noscript>` block explains
plainly why: the photo is resized in the browser before it is sent, so scanning needs JavaScript
enabled for this site, and books can still be added from `/add` in the meantime. The failure mode to
avoid is a page that looks operable and does nothing when tapped.

### `/scan/:batchId` — review

Loads through `scanBatch(db, batchId)`, which returns `null` for a missing or non-photo batch → 404.

Above the list, a collapsed `<details>` holds the photo from `/scans/:batchId`, for checking a
questionable match against the actual spine. Below the list, what this scan cost — the
`type = "vision_scan"` run whose summary names this batch, priced by `actualCost` from its own
stored snapshot — and the lifetime total. A batch with no such run (possible only for rows written
before this slice) shows the total alone rather than a zero.

Groups, in order, each with a count `Badge`:

| Group | Contents |
|---|---|
| Pick a match | `needs_review` with more than one candidate; radios, first pre-selected |
| Ready to add | `needs_review` with exactly one candidate — how 1a records a confident match |
| Already in your library | as above, but the single candidate resolves to an existing `libraryEntry`; checkbox off, badge showing its current status |
| No match | `unresolved`: the spine text, a link to `/add?q=…&author=…`, and Retry only when `unavailableProviders` is set |
| Added | `resolved`, each linking to its work; populated after submitting |

Grouping is decided by candidate count first: an item with several candidates stays under *Pick a
match* even when one of them is already in the library. The "already in your library" badge is a
property of a **candidate**, so it renders beside whichever radio options match an existing entry,
and only a single-candidate item is moved into its own group and unchecked.

A row is: checkbox, `CoverThumb`, `title — authors`, the provider, `read as: "<spine text>"`, and a
status `<select>` defaulting to the status carried in the query parameter. One `<Form>` wraps every group; fields are keyed by item id
(`include`, `candidate`, `status`) and a single *Add N books* button submits them. The action
collects the checked rows and calls `addScannedBooks`, which already re-validates batch ownership and
status server-side — the client-side grouping is convenience, not the boundary.

### `app/lib/scan.server.ts`

Two additions to the module 1a shipped:

- Each candidate returned by `scanBatch` is annotated with `existing: { workId, status } | null`,
  from the same lookup chain `ingestCandidate` uses, minus the insert.
- `VisionRunSummary` gains an optional `batchId`, and `recordVisionUsage` accepts it, so the review
  page can report what *this* scan cost rather than only the lifetime total. `totalVisionSpend`'s
  structural guard ignores unknown fields, so existing history is unaffected and a zero-book scan
  still counts toward spend without a batch.

### Error states

The six conditions from the parent spec, unchanged in classification. A missing key is a loader
state replacing the capture control entirely, so it is known before a photograph is taken. The other
five arrive as a `VisionError` caught in the action, returned as action data and rendered above the
form; the chosen photo stays selected so retrying costs one tap.

### Carried over from 1a's review

Both in `app/routes/_app.import_.$batchId.tsx`, per ROADMAP:

- `skip` and `retry` take an unscoped `itemId`, so a POST to any batch URL can skip or reset any
  item. Scope the lookup to `params.batchId`, as `resolve` now does.
- The photo-batch guard sits inside the `resolve` branch, relying on `processBatch`'s `!isPhoto`
  gate in another file. Hoist it above the intent chain so the action is self-contained.

## Testing

- `tests/routes.scan.test.ts` — missing key is a loader state; a model outside the allowlist is
  rejected; an oversized body is rejected; zero books creates no batch but still records usage; each
  of the five `VisionError` kinds renders its own copy.
- `tests/routes.scan-batch.test.ts` — grouping by state; a candidate already in the library is
  flagged and a single-candidate duplicate defaults to unchecked; a garbage `?status=` falls back to
  `read`; add applies per-row statuses; an item from another batch is refused; the image route
  requires auth and 404s for a non-photo batch.
- `tests/routes.import.test.ts` — extended for the two carried-over fixes: `skip` and `retry` against
  an item outside the URL's batch 404, and every intent 404s on a photo batch.
- `tests/scan.test.ts` — extended for the candidate annotation and the `batchId` on the run summary.
- `e2e/scan.spec.ts` — under `FIXTURE_VISION=1`, a real JPEG fixture through the canvas resize, from
  upload to added books.

## Out of scope

- Per-book crops and bounding boxes (Slice 2).
- The single-cover fast path (Slice 3).
- A scan history list. Photo batches stay excluded from `/import`, and a batch remains reachable at
  its URL; a browsable list of past scans is a surface nothing has asked for yet.
- Deleting a batch or its stored image.
- Barcode capture.
