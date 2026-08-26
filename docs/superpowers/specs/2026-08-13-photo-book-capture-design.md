# Adding books by photograph

Date: 2026-08-13
Closes the two ROADMAP Acquisition lines: *"add using a photo, of the ISBN or cover art"* and
*"take a photo of a bookshelf and have it parse and add all the books found there."*

## Problem

Every route into the library today is typed or imported. The SJPL borrowing history covers what was
borrowed; `/add` covers what you remember to search for. Neither covers the books already on the
shelf, which is the largest body of "have I read this?" evidence in the house and the one that never
gets entered because entering forty spines by hand is not something anyone does twice.

A photograph is the obvious input. The work is turning a photograph into library rows that are
trustworthy enough to answer the question the app exists to answer.

## Decisions

**A shelf photo is an import batch.** `import_batch` + `import_item` already model exactly this
shape: N raw records, each resolved against metadata providers, each triaged into confident /
ambiguous / unresolved, with per-item review, dedupe against the existing catalogue, retry, and —
since PR #29 — provider-outage handling. A photo produces N raw records. Building a second pipeline
would mean maintaining a second copy of the four things PRs #27–#29 were spent getting right.

Two findings made this cheaper than expected: `import_batch.source` is a plain text column
hard-coded to `"sjpl"` in exactly two places and read by nothing, and `addConsumptionEvent`'s source
union at `app/lib/catalog.server.ts:113` is already `"sjpl" | "manual" | "barcode" | "vision"` — an
earlier phase reserved the value.

**Photo batches resolve but do not attach.** This is where the reuse costs something and it is worth
stating plainly. SJPL's pipeline attaches an exact match to the library the moment `processBatch`
finds one. The photo review flow adds nothing until the user presses *Add*, because the per-book
status override has to happen before the row exists. So `processBatch` skips `attachWork` for photo
batches, and a bulk-add action attaches with the chosen statuses. `attachWork` is parameterised with
`{ source, libraryStatus }`; it currently hard-codes `"sjpl"` and `"read"`.

**Shared data model and resolution, separate review screen.** `/import/:batchId` is a desktop triage
table and stays exactly as it is. Photos get `/scan/:batchId`, built phone-first around confirm-and-add.
Reuse where the logic is genuinely the same; diverge where the interaction genuinely differs.

**Scanned books default to `read`, overridable per book.** A shelf holds books you own, and owning is
not reading. Defaulting to `read` matches the intent of the feature; the per-book override in review
stops a shelf with unread books from silently corrupting the answer to "did I read that already?".

**The browser resizes the image before upload.** A single `<canvas>` resize to 2576px on the long
edge does three jobs at once: it matches Claude Opus 5's high-resolution ceiling so model
coordinates map 1:1 to stored pixels with no scale-factor arithmetic, it turns a 4 MB phone
photograph into a few hundred KB over the LAN, and it guarantees the stored image is byte-for-byte
what the model saw. Crops are then pure CSS, so the project acquires no image-processing dependency
and no native build step in Docker.

**Capture uses a file input, not `getUserMedia`.** `<input type="file" accept="image/*">` reaches
the phone's native camera and works over plain `http://` on a LAN. Live in-page preview would
require a secure context and therefore TLS work, for no gain.

**Two file inputs, because `capture` is all-or-nothing.** On Android Chrome the attribute admits no
middle ground: with `capture="environment"` the picker is skipped entirely and an existing photo is
unreachable; without it Chrome opens the media picker, which offers no camera. A shelf is usually
photographed on the spot, but a photo taken earlier — or on another device — is a normal thing to
want to scan, so both routes get their own control ("Camera" and "Choose a photo") over a shared
change handler. Revised 2026-08-26, after the single-input version shipped promising "or choose one
from this device" in copy while making it impossible.

**Estimates use list prices, never promotional ones.** Claude Sonnet 5 carries a promotional
$2/$10 per MTok through 2026-08-31. The table uses its list $3/$15. An estimate that reads low the
moment a promotion lapses is worse than one that reads slightly high throughout.

**Stored cost records carry their own price snapshot.** Each scan records token counts *and* the
per-MTok prices used. Recomputing history against a later table edit would silently rewrite what was
actually spent.

*Accepted cost:* scanning sends photographs to the Anthropic API. That is inherent to the feature,
not incidental, and the README must say so — this project is intended to be shared.

## Design

### `app/providers/vision.server.ts`

A third external service alongside `openlibrary.server.ts` and `googlebooks.server.ts`.

```ts
export type ExtractedBook = {
  title: string;
  authors: string[];
  box?: { x: number; y: number; width: number; height: number }; // pixels, in the stored image
};

export type Extraction = {
  books: ExtractedBook[];
  usage: { model: string; inputTokens: number; outputTokens: number };
};

export async function extractBooks(image: {
  data: string;          // base64, no data: prefix
  mediaType: string;     // "image/jpeg"
  width: number;
  height: number;
}, opts: { model: string }): Promise<Extraction>;
```

`claude-opus-5` by default. Adaptive thinking is left on — disabling it on Opus 5 risks internal
tags leaking into the visible response — with `output_config: { effort: "low", format: { type:
"json_schema", schema } }`. Structured outputs guarantee schema-valid JSON, removing brittle parsing.
The raw JSON-schema form is used rather than `messages.parse()` so that `zod` stays out of an
11-dependency project; `@anthropic-ai/sdk` is the only addition.

Two robustness measures: `stop_reason === "refusal"` is checked before reading content, and
`fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) re-runs a declined request on Claude
Opus 4.8 server-side. Photographs of bookshelves should not trip a safety classifier, but the
failure mode without these is a confusing empty result rather than a clear one.

`max_tokens` is 4096 — roughly forty books' worth of output plus thinking headroom — with a 60-second
client timeout.

**Vision failures stay outside the provider-outage vocabulary.** `ProviderUnavailableError` and
`UnavailableProviders` describe a *metadata* provider degrading a result. A vision failure means the
scan did not happen at all. Different failure, different message, different recovery.

### `app/lib/vision-pricing.ts`

Client-safe, so the scan page can render an estimate without a server round trip.

```ts
export const VISION_MODELS = ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"] as const;
export type VisionModel = (typeof VISION_MODELS)[number];

// List prices per MTok, as of 2026-08-13 — https://platform.claude.com/docs/en/pricing
// Deliberately NOT Sonnet 5's promotional $2/$10, which lapses 2026-08-31.
export const PRICES: Record<VisionModel, { input: number; output: number }>;

export function imageTokens(width: number, height: number, model: VisionModel): number;
export function estimateCost(width: number, height: number, model: VisionModel): { low: number; high: number };
export function actualCost(usage, prices): number;
export function formatUsd(n: number): string; // "6¢" under a dollar, "$1.34" above
```

`imageTokens` is `min(cap, ceil(width * height / 750))`, where the cap is 4784 for the
high-resolution models and 1600 for `claude-haiku-4-5`, which is not in that tier.

`estimateCost` returns a **range**, not a single number, and the UI renders it as one
("~2½¢–6¢"). Before the photograph is taken the app cannot know whether it is looking at one cover
or forty spines, and output tokens dominate the total on a full shelf. `low` assumes a single book's
output, `high` assumes forty plus thinking headroom. A single invented number here would be wrong in
one direction or the other every time.

### Configuration — `app/lib/config.server.ts`

```ts
export function anthropicApiKey(): string | undefined;   // ANTHROPIC_API_KEY
export function defaultVisionModel(): VisionModel;       // VISION_MODEL, default "claude-opus-5"
export function fixtureVision(): boolean;                // FIXTURE_VISION === "1"
```

`defaultVisionModel` falls back to the default when the env var names something not in the
allowlist, rather than throwing at startup.

`FIXTURE_VISION=1` returns a canned extraction, mirroring the existing `FIXTURE_PROVIDERS`, so the
Vitest suite and all Playwright specs run with no API key and no network.

### Migration `drizzle/0007_*.sql`

```sql
ALTER TABLE `import_batch` ADD `image_path` text;
ALTER TABLE `import_batch` ADD `image_width` integer;
ALTER TABLE `import_batch` ADD `image_height` integer;
```

Three nullable columns, NULL for every SJPL batch. The bounding box needs no column: it lives inside
`import_item.raw`, which is already the extraction record.

Cost tracking needs no migration. `job_run.type` is plain text already carrying `"import"` and
`"release_check"`; scans add `"vision_scan"` with a summary JSON of
`{ model, inputTokens, outputTokens, inputPricePerMTok, outputPricePerMTok, books }`.

### `app/lib/scan.server.ts`

```ts
export function createBatchFromPhoto(db, extraction, image): { batchId: number; bookCount: number };
export function recordVisionUsage(db, usage): void;
export function totalVisionSpend(db): { usd: number; scans: number; since: string | null };
export function scanBatch(db, batchId): { batch; items } | null;
export function addScannedBooks(db, batchId, choices: { itemId: number; candidateIndex: number; status: string }[]): number;
```

`createBatchFromPhoto` writes the resized JPEG to `data/scans/<batchId>.jpg` — the filename derives
from the batch id, never from user input — and inserts one `import_item` per extracted book with
`raw` set to the `ExtractedBook` JSON.

`addScannedBooks` runs in one transaction and calls the existing `resolveItemWithCandidate` path,
which already attaches through `attachWork`. Each `status` is validated against the `library_entry`
status enum in `app/db/schema.ts` — the same set `/add` offers — and a value outside it rejects the
whole request rather than silently defaulting.

### `app/lib/resolve.server.ts`

A sibling to `resolveSjplRecord`, sharing its `Resolution` return type:

```ts
export async function resolvePhotoRecord(
  book: ExtractedBook,
  providers: MetadataProvider[],
): Promise<Resolution>;
```

Much simpler than the SJPL path — no ISBNs, no `[videorecording]` markers, no SJPL title grammar.
Title-plus-author search across providers; exact `matchKey` hit is `auto`, other hits are
`needs_review`, nothing is `unresolved`. It collects `UnavailableProviders` the same way, so a
cooling provider during a scan reports honestly.

### `app/lib/import.server.ts`

`processBatch` loads the batch and dispatches on `source`: `resolvePhotoRecord` for `"photo"`,
`resolveSjplRecord` otherwise. For photo batches it stores the resolution's candidates and sets
`needs_review`, and **does not call `attachWork`** — nothing enters the library until the user
confirms.

A photo batch therefore never produces an `auto` item. The resolver's `kind` is still meaningful, but
it is advisory rather than terminal: an `auto` resolution is written as a single pre-selected
candidate, a `needs_review` resolution as several with none pre-selected, and `unresolved` as an item
with no candidates. That is the whole behavioural difference between the two batch types.

`attachWork` gains `{ source, libraryStatus }`, replacing the hard-coded `"sjpl"` and `"read"`.
Existing SJPL callers pass those values explicitly, so their behaviour is unchanged.

### Routes

**`/scan` (`app/routes/_app.scan.tsx`)**

Loader returns the default model, the allowlist with per-model price metadata, the running spend
total, and — critically — whether the API key is configured, so a missing key is reported *before*
a photograph is taken rather than as a 500 afterwards.

The page holds two `<input type="file" accept="image/*">` controls — one carrying
`capture="environment"` for the camera, one without it for an existing photo — a model radio group
showing a live estimate per model, and the batch-level status selector defaulting to `read`. Client
script resizes the chosen image on a `<canvas>` to 2576px on the long edge, exports JPEG at 0.85,
and submits it with its dimensions as multipart form data. Uploads over 8 MB are rejected server-side.

The action validates the model against the allowlist, calls `extractBooks`, records usage, creates
the batch, runs `processBatch`, and redirects to `/scan/:batchId`. An extraction returning zero books
does not create a batch; it returns a "no books found" message with advice about lighting and angle.

**`/scan/:batchId` (`app/routes/_app.scan_.$batchId.tsx`)**

One row per extracted book: a checkbox (checked by default), the extracted text as read from the
spine, the resolved candidates as radio options, and a status `<select>` defaulting to `read`. A
single *Add N books* submit. Below the list, the scan's actual cost. Unresolved rows render
unchecked with an explanation rather than being hidden.

### Error states

Six, distinguished by the SDK's typed errors, each with its own copy:

| Condition | Detection | Message |
|---|---|---|
| Key not configured | `anthropicApiKey()` undefined, at loader time | Names `ANTHROPIC_API_KEY` and points at the README |
| Key rejected | `AuthenticationError` (401) | The key was rejected — check it hasn't been revoked |
| Billing or credit | 403 with `.type === "billing_error"` | Anthropic billing needs attention; links to the console |
| Rate limited | `RateLimitError` (429) | Too many scans just now; try again shortly |
| Overloaded | 529 | Anthropic is busy; retryable |
| Network unreachable | `APIConnectionError` | Could not reach the API; check connectivity |

The first is a page state, not an error — it renders instead of the capture control.

## Increments

**Slice 1a — the scanning pipeline.** Extraction module, pricing module, config, migration,
`resolvePhotoRecord`, `processBatch` source dispatch, `attachWork` parameterisation, and
`scan.server.ts` including cost recording and the spend total. All six failure conditions are
*classified* here — `extractBooks` rejects with a discriminated `VisionError`; the copy for each
lives with the UI in 1b.

This slice ships **no user-visible change**. That is the cost of splitting here, and it is worth
paying: it puts the whole uncertain part — a new paid external dependency, structured-output
parsing, refusal handling, price arithmetic — behind unit tests before any interface is built on
top of it. It is mergeable and reviewable on its own; it simply has no route yet.

**Slice 1b — the capture and review UI.** `/scan` and `/scan/:batchId`, the browser-side canvas
resize, the model picker, the estimate range, the running total, per-book status selection, bulk
add, the six error messages, the e2e spec, and the README note about photographs being sent to the
Anthropic API. Works for one cover or forty spines: a cover photograph is simply a batch of one.

**Slice 2 — per-book crops.** Bounding boxes requested in the extraction schema, validated against
image bounds, and rendered as CSS-positioned crops beside each review row. Separate because boxes are
the least reliable part of the extraction and must not gate the feature.

**Slice 3 — single-cover fast path.** When extraction yields exactly one book, skip the list and land
on a confirm card.

## Testing

- `tests/vision.test.ts` — the Anthropic SDK mocked: request shape (model, schema, image block,
  dimensions), structured-output parsing, refusal handling, each of the six error mappings, and
  out-of-bounds box rejection.
- `tests/vision-pricing.test.ts` — `imageTokens` at and above the cap and for the non-high-res tier;
  `estimateCost` monotonic in model price; `formatUsd` either side of a dollar.
- `tests/resolve.test.ts` — `resolvePhotoRecord` exact match, near match, no match, and outage
  reporting, using the existing fake-provider helpers.
- `tests/import.test.ts` — a photo batch resolves without attaching; an SJPL batch still attaches;
  `attachWork`'s new parameters do not change SJPL behaviour.
- `tests/scan.test.ts` — `createBatchFromPhoto` writes the image and one item per book;
  `addScannedBooks` applies per-book statuses and writes `source: "vision"` consumption events;
  `totalVisionSpend` sums across job runs using each run's stored price snapshot.
- `tests/routes.scan.test.ts` — loader reports a missing key; action rejects a model outside the
  allowlist; action rejects an oversized upload; zero books creates no batch.
- `e2e/scan.spec.ts` — under `FIXTURE_VISION=1`, the whole flow from upload to added books.

## Out of scope

- **ISBN barcode capture.** A different technique — digit reading or a barcode library — and a
  separate ROADMAP line. It should not ride along on the vision work.
- **Movie and TV covers.** Release detection still has no provider for them (existing ROADMAP line);
  extracting a DVD spine would produce a work nothing can enrich.
- **A settings page.** Model choice is an env default plus a per-scan override. The app has no other
  preferences to justify the route and the table.
- **A spend cap.** The running total makes spend visible; a hard ceiling that blocks scanning is a
  separate decision, and at single-digit cents per scan the visibility is the part that matters.
- **Re-running extraction on a stored photo.** The image is kept for review crops, not as a
  re-processing queue.
