# Photo Capture — Slice 1a (Scanning Pipeline) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the server-side pipeline that turns a photograph into resolved, reviewable import items — with no route and no UI.

**Architecture:** A new `vision.server.ts` calls the Anthropic API with structured output and classifies every failure into a discriminated `VisionError`. A client-safe `vision-pricing.ts` owns the model allowlist, list prices, and cost arithmetic. Extracted books become an `import_batch` with `source: "photo"`, resolved by a new `resolvePhotoRecord` through the existing provider machinery. `processBatch` dispatches on batch source and — for photo batches only — resolves without attaching, because nothing may enter the library until the user confirms in Slice 1b.

**Tech Stack:** TypeScript, `@anthropic-ai/sdk` 0.117.1, Drizzle ORM + better-sqlite3, Vitest.

Spec: `docs/superpowers/specs/2026-08-13-photo-book-capture-design.md`

## Global Constraints

- Model allowlist is exactly `["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"]`. A model string from anywhere else must never reach the API.
- Prices are **list** prices per MTok as of 2026-08-13: Opus 5 `$5/$25`, Sonnet 5 `$3/$15`, Haiku 4.5 `$1/$5`. Do **not** use Sonnet 5's promotional `$2/$10`, which lapses 2026-08-31.
- Image token caps: `4784` for `claude-opus-5` and `claude-sonnet-5`; `1600` for `claude-haiku-4-5`, which is not in the high-resolution tier.
- `estimateCost` returns a **range** `{ low, high }`, never a single number.
- Stored cost records carry their own price snapshot (`inputPricePerMTok`, `outputPricePerMTok`) so a later price-table edit cannot rewrite history.
- Photo batches **never** call `attachWork`. `processBatch` resolves and records candidates only.
- A photo batch never produces an `auto` item: an `auto` resolution is written as `needs_review` with a single pre-selected candidate.
- Scan image filenames derive from the batch id, never from user input.
- `@anthropic-ai/sdk@0.117.1` types `fallbacks: "default"` (`BetaFallbacksParam = Array<BetaFallbackParam> | 'default'`) and `output_config.effort`. **No type casts or `@ts-expect-error` are needed anywhere in this plan.** Pin that version.
- `FIXTURE_VISION=1` must make the whole pipeline runnable with no API key and no network, mirroring the existing `FIXTURE_PROVIDERS`.
- Run `npx vitest run <file>` for a single file; `npm test` for the suite; `npm run typecheck` before each commit.
- Baseline before this plan: **349 tests passing across 30 files**, typecheck clean.

## File Structure

| File | Responsibility |
|---|---|
| `app/lib/vision-pricing.ts` (new) | Model allowlist, list prices, token/cost arithmetic, formatting. Client-safe — no server imports, so Slice 1b's UI can render an estimate without a round trip. |
| `app/providers/vision.server.ts` (new) | The Anthropic call, structured-output parsing, failure classification, fixture mode. |
| `app/lib/scan.server.ts` (new) | Photo batch creation, image persistence, cost recording, spend total, bulk add. |
| `app/lib/config.server.ts` | Four new accessors. |
| `app/db/schema.ts` | Three nullable `import_batch` columns. |
| `app/lib/resolve.server.ts` | `resolvePhotoRecord`, sibling to `resolveSjplRecord`. |
| `app/lib/import.server.ts` | `attachWork` parameterisation, `processBatch` source dispatch. |

---

### Task 1: Pricing and estimation

**Files:**
- Create: `app/lib/vision-pricing.ts`
- Test: `tests/vision-pricing.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `VISION_MODELS`, `type VisionModel`, `isVisionModel(v: string): v is VisionModel`, `PRICES: Record<VisionModel, { input: number; output: number }>`, `imageTokens(width: number, height: number, model: VisionModel): number`, `estimateCost(width: number, height: number, model: VisionModel): { low: number; high: number }`, `actualCost(usage: { inputTokens: number; outputTokens: number }, prices: { input: number; output: number }): number`, `formatUsd(n: number): string`.

- [ ] **Step 1: Write the failing test**

Create `tests/vision-pricing.test.ts`:

```ts
import { expect, test } from "vitest";
import {
  actualCost, estimateCost, formatUsd, imageTokens, isVisionModel, PRICES, VISION_MODELS,
} from "../app/lib/vision-pricing";

test("the allowlist is exactly the three supported models", () => {
  expect([...VISION_MODELS]).toEqual(["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"]);
  expect(isVisionModel("claude-opus-5")).toBe(true);
  expect(isVisionModel("claude-3-opus-20240229")).toBe(false);
  expect(isVisionModel("")).toBe(false);
});

test("prices are list prices, not Sonnet 5's promotional rate", () => {
  expect(PRICES["claude-opus-5"]).toEqual({ input: 5, output: 25 });
  // $3/$15, NOT the promotional $2/$10 that lapses 2026-08-31.
  expect(PRICES["claude-sonnet-5"]).toEqual({ input: 3, output: 15 });
  expect(PRICES["claude-haiku-4-5"]).toEqual({ input: 1, output: 5 });
});

test("imageTokens scales with area below the cap", () => {
  // 750px^2 per token: a 750x1000 image is 750000/750 = 1000 tokens.
  expect(imageTokens(750, 1000, "claude-opus-5")).toBe(1000);
});

test("imageTokens is capped, and the cap is lower off the high-resolution tier", () => {
  // A full 2576px-long-edge photo is far above either cap.
  expect(imageTokens(2576, 1932, "claude-opus-5")).toBe(4784);
  expect(imageTokens(2576, 1932, "claude-sonnet-5")).toBe(4784);
  expect(imageTokens(2576, 1932, "claude-haiku-4-5")).toBe(1600);
});

test("imageTokens is zero for degenerate dimensions", () => {
  expect(imageTokens(0, 1000, "claude-opus-5")).toBe(0);
  expect(imageTokens(-5, 1000, "claude-opus-5")).toBe(0);
});

test("estimateCost returns a range, low below high", () => {
  const e = estimateCost(2576, 1932, "claude-opus-5");
  expect(e.low).toBeGreaterThan(0);
  expect(e.high).toBeGreaterThan(e.low);
});

test("estimateCost orders the models by price for the same image", () => {
  const opus = estimateCost(2576, 1932, "claude-opus-5");
  const sonnet = estimateCost(2576, 1932, "claude-sonnet-5");
  const haiku = estimateCost(2576, 1932, "claude-haiku-4-5");
  expect(opus.high).toBeGreaterThan(sonnet.high);
  expect(sonnet.high).toBeGreaterThan(haiku.high);
});

test("actualCost is exact arithmetic over the supplied prices", () => {
  // 1,000,000 in at $5 + 1,000,000 out at $25 = $30 exactly.
  expect(actualCost({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, { input: 5, output: 25 }))
    .toBeCloseTo(30, 10);
  expect(actualCost({ inputTokens: 4784, outputTokens: 1102 }, { input: 5, output: 25 }))
    .toBeCloseTo(4784 / 1e6 * 5 + 1102 / 1e6 * 25, 10);
});

test("actualCost uses the prices it is given, not the current table", () => {
  // A historical run recorded at a since-changed price must still price at that rate.
  expect(actualCost({ inputTokens: 1_000_000, outputTokens: 0 }, { input: 2, output: 10 }))
    .toBeCloseTo(2, 10);
});

test("formatUsd switches units at a dollar", () => {
  expect(formatUsd(0.0598)).toBe("6.0¢");
  expect(formatUsd(0.001)).toBe("0.1¢");
  expect(formatUsd(0)).toBe("0.0¢");
  expect(formatUsd(1.337)).toBe("$1.34");
  expect(formatUsd(12)).toBe("$12.00");
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/vision-pricing.test.ts`
Expected: FAIL — `Failed to resolve import "../app/lib/vision-pricing"`.

- [ ] **Step 3: Create `app/lib/vision-pricing.ts`**

```ts
export const VISION_MODELS = ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"] as const;
export type VisionModel = (typeof VISION_MODELS)[number];

export function isVisionModel(v: string): v is VisionModel {
  return (VISION_MODELS as readonly string[]).includes(v);
}

/**
 * List prices in USD per million tokens, as of 2026-08-13.
 * https://platform.claude.com/docs/en/pricing
 *
 * Deliberately NOT Claude Sonnet 5's promotional $2/$10, which lapses 2026-08-31:
 * an estimate that reads low the moment a promotion ends is worse than one that
 * reads slightly high throughout.
 */
export const PRICES: Record<VisionModel, { input: number; output: number }> = {
  "claude-opus-5": { input: 5, output: 25 },
  "claude-sonnet-5": { input: 3, output: 15 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

/** Opus 5 and Sonnet 5 accept high-resolution images; Haiku 4.5 is not in that tier. */
const IMAGE_TOKEN_CAP: Record<VisionModel, number> = {
  "claude-opus-5": 4784,
  "claude-sonnet-5": 4784,
  "claude-haiku-4-5": 1600,
};

const PIXELS_PER_TOKEN = 750;
/** Title, authors, and JSON scaffolding for one extracted book. */
const OUTPUT_TOKENS_PER_BOOK = 35;
/** Headroom for adaptive thinking at effort "low". */
const THINKING_TOKENS = 400;
/** A full shelf, for the top of the estimate range. */
const SHELF_BOOKS = 40;

export function imageTokens(width: number, height: number, model: VisionModel): number {
  if (width <= 0 || height <= 0) return 0;
  return Math.min(IMAGE_TOKEN_CAP[model], Math.ceil((width * height) / PIXELS_PER_TOKEN));
}

/**
 * A range, not a number. Before the photo is taken we cannot know whether it shows
 * one cover or forty spines, and output tokens dominate the total on a full shelf.
 */
export function estimateCost(
  width: number,
  height: number,
  model: VisionModel,
): { low: number; high: number } {
  const { input, output } = PRICES[model];
  const inputCost = (imageTokens(width, height, model) / 1e6) * input;
  const outputCost = (books: number) =>
    ((books * OUTPUT_TOKENS_PER_BOOK + THINKING_TOKENS) / 1e6) * output;
  return { low: inputCost + outputCost(1), high: inputCost + outputCost(SHELF_BOOKS) };
}

export function actualCost(
  usage: { inputTokens: number; outputTokens: number },
  prices: { input: number; output: number },
): number {
  return (usage.inputTokens / 1e6) * prices.input + (usage.outputTokens / 1e6) * prices.output;
}

export function formatUsd(n: number): string {
  return n < 1 ? `${(n * 100).toFixed(1)}¢` : `$${n.toFixed(2)}`;
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run tests/vision-pricing.test.ts && npm run typecheck`
Expected: PASS, 10 tests; typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add app/lib/vision-pricing.ts tests/vision-pricing.test.ts
git commit -m "feat: pricing and cost estimation for photo scanning

List prices only — Sonnet 5's promotional rate lapses 2026-08-31, and an
estimate that reads low the moment it does is worse than one that reads
slightly high throughout. Estimates are a range because output tokens
dominate and book count is unknown before the photo is taken.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 2: Configuration

**Files:**
- Modify: `app/lib/config.server.ts` (append)
- Modify: `.env.example`
- Test: `tests/config.test.ts`

**Interfaces:**
- Consumes: `VISION_MODELS`, `isVisionModel`, `type VisionModel` from `app/lib/vision-pricing`.
- Produces: `anthropicApiKey(): string | undefined`, `defaultVisionModel(): VisionModel`, `fixtureVision(): boolean`, `scansDir(): string`.

- [ ] **Step 1: Write the failing test**

Append to `tests/config.test.ts`, and add the four new keys to the existing `afterEach` cleanup block at the top of the file so they don't leak between tests:

```ts
afterEach(() => {
  delete process.env.DATABASE_PATH;
  delete process.env.SESSION_SECRET;
  delete process.env.NODE_ENV;
  delete process.env.GOOGLE_BOOKS_API_KEY;
  delete process.env.APP_PASSWORD_HASH;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.VISION_MODEL;
  delete process.env.FIXTURE_VISION;
  delete process.env.SCANS_DIR;
});
```

```ts
test("anthropicApiKey reads env and defaults to undefined", async () => {
  const { anthropicApiKey } = await import("../app/lib/config.server");
  expect(anthropicApiKey()).toBeUndefined();
  process.env.ANTHROPIC_API_KEY = "sk-ant-test";
  expect(anthropicApiKey()).toBe("sk-ant-test");
});

test("anthropicApiKey treats an empty string as unset", async () => {
  process.env.ANTHROPIC_API_KEY = "";
  const { anthropicApiKey } = await import("../app/lib/config.server");
  expect(anthropicApiKey()).toBeUndefined();
});

test("defaultVisionModel defaults to Opus 5 and honours a valid override", async () => {
  const { defaultVisionModel } = await import("../app/lib/config.server");
  expect(defaultVisionModel()).toBe("claude-opus-5");
  process.env.VISION_MODEL = "claude-sonnet-5";
  expect(defaultVisionModel()).toBe("claude-sonnet-5");
});

test("defaultVisionModel falls back rather than throwing on an unknown model", async () => {
  // Starting the whole app must not fail because of a typo in an optional env var.
  process.env.VISION_MODEL = "claude-3-opus-20240229";
  const { defaultVisionModel } = await import("../app/lib/config.server");
  expect(defaultVisionModel()).toBe("claude-opus-5");
});

test("fixtureVision is true only for exactly \"1\"", async () => {
  const { fixtureVision } = await import("../app/lib/config.server");
  expect(fixtureVision()).toBe(false);
  process.env.FIXTURE_VISION = "true";
  expect(fixtureVision()).toBe(false);
  process.env.FIXTURE_VISION = "1";
  expect(fixtureVision()).toBe(true);
});

test("scansDir defaults beside the database and honours env", async () => {
  const { scansDir } = await import("../app/lib/config.server");
  expect(scansDir()).toBe("data/scans");
  process.env.SCANS_DIR = "/tmp/scans";
  expect(scansDir()).toBe("/tmp/scans");
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/config.test.ts`
Expected: FAIL — `anthropicApiKey is not a function` (the export does not exist).

- [ ] **Step 3: Append to `app/lib/config.server.ts`**

Add the import at the top of the file, beside the existing imports:

```ts
import { isVisionModel, type VisionModel } from "./vision-pricing";
```

Append these functions:

```ts
export function anthropicApiKey(): string | undefined {
  return process.env.ANTHROPIC_API_KEY || undefined;
}

/**
 * Falls back rather than throwing on an unrecognised value: a typo in an optional
 * env var must not stop the whole app from starting.
 */
export function defaultVisionModel(): VisionModel {
  const v = process.env.VISION_MODEL;
  return v && isVisionModel(v) ? v : "claude-opus-5";
}

export function fixtureVision(): boolean {
  return process.env.FIXTURE_VISION === "1";
}

export function scansDir(): string {
  return process.env.SCANS_DIR || "data/scans";
}
```

- [ ] **Step 4: Update `.env.example`**

Append:

```
ANTHROPIC_API_KEY=   # optional; required for photo scanning (console.anthropic.com). Photos are sent to this API.
VISION_MODEL=claude-opus-5   # claude-opus-5 | claude-sonnet-5 | claude-haiku-4-5
```

- [ ] **Step 5: Run it to verify it passes**

Run: `npx vitest run tests/config.test.ts && npm run typecheck`
Expected: PASS — the six pre-existing config tests plus six new ones; typecheck clean.

- [ ] **Step 6: Commit**

```bash
git add app/lib/config.server.ts tests/config.test.ts .env.example
git commit -m "feat: configuration for photo scanning

ANTHROPIC_API_KEY, VISION_MODEL (validated against the allowlist, falling
back rather than throwing), FIXTURE_VISION, and SCANS_DIR.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 3: Vision extraction

**Files:**
- Create: `app/providers/vision.server.ts`
- Modify: `package.json` (add `@anthropic-ai/sdk`)
- Test: `tests/vision.test.ts`

**Interfaces:**
- Consumes: `anthropicApiKey()`, `fixtureVision()` from `app/lib/config.server`; `type VisionModel` from `app/lib/vision-pricing`.
- Produces: `type ExtractedBook = { title: string; authors: string[] }`, `type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp"`, `type VisionUsage = { model: VisionModel; inputTokens: number; outputTokens: number }`, `type Extraction = { books: ExtractedBook[]; usage: VisionUsage }`, `type VisionErrorKind`, `class VisionError extends Error` with readonly `kind: VisionErrorKind`, `extractBooks(image: { data: string; mediaType: ImageMediaType }, opts: { model: VisionModel }): Promise<Extraction>`.

**Two deliberate deviations from the spec's signature, both YAGNI:** the spec shows `extractBooks` taking `width`/`height` and `ExtractedBook` carrying an optional `box`. Neither is used in Slice 1a — dimensions are needed only to validate bounding boxes against the image bounds, and boxes arrive in Slice 2. `mediaType` is a union rather than `string` so the SDK's image-source type is satisfied without a cast.

**Note on failure classification:** the spec names six configuration/transport states; this task adds `refused` and `bad_response` for response-level failures, giving eight `VisionErrorKind` values. Classification reads `error.status` and `error.type` rather than `instanceof`, because **`instanceof` cannot distinguish a billing failure from a permission failure** — both are 403 and both are `PermissionDeniedError`. `.type` is the documented programmatic classifier. Structured fields also keep the mocked-transport tests honest.

- [ ] **Step 1: Install the SDK**

Run: `npm install --save-exact @anthropic-ai/sdk@0.117.1`
Expected: `package.json` gains `"@anthropic-ai/sdk": "0.117.1"`.

Pin exactly. This version types `fallbacks: "default"` and `output_config.effort`; a floating range could regress those and force casts.

- [ ] **Step 2: Write the failing test**

Create `tests/vision.test.ts`:

```ts
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const create = vi.fn();

vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn(() => ({ beta: { messages: { create } } })),
}));

beforeEach(() => {
  create.mockReset();
  process.env.ANTHROPIC_API_KEY = "sk-ant-test";
  delete process.env.FIXTURE_VISION;
});

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.FIXTURE_VISION;
});

const image = { data: "AAAA", mediaType: "image/jpeg" } as const;

function ok(books: unknown, usage = { input_tokens: 4784, output_tokens: 900 }) {
  return {
    stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify({ books }) }],
    usage,
  };
}

test("extractBooks sends the image and returns the parsed books with usage", async () => {
  create.mockResolvedValue(ok([{ title: "Dune", authors: ["Frank Herbert"] }]));
  const { extractBooks } = await import("../app/providers/vision.server");

  const out = await extractBooks(image, { model: "claude-sonnet-5" });

  expect(out.books).toEqual([{ title: "Dune", authors: ["Frank Herbert"] }]);
  expect(out.usage).toEqual({ model: "claude-sonnet-5", inputTokens: 4784, outputTokens: 900 });

  const params = create.mock.calls[0][0];
  expect(params.model).toBe("claude-sonnet-5");
  expect(params.output_config.format.type).toBe("json_schema");
  expect(params.output_config.effort).toBe("low");
  expect(params.fallbacks).toBe("default");
  const imageBlock = params.messages[0].content.find((b: any) => b.type === "image");
  expect(imageBlock.source).toMatchObject({ type: "base64", media_type: "image/jpeg", data: "AAAA" });
});

test("extractBooks rejects with not_configured before calling the API", async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const { extractBooks, VisionError } = await import("../app/providers/vision.server");
  const err = await extractBooks(image, { model: "claude-opus-5" }).catch((e) => e as InstanceType<typeof VisionError>);
  expect(err.kind).toBe("not_configured");
  expect(create).not.toHaveBeenCalled();
});

test("extractBooks maps each API failure to its own kind", async () => {
  const { extractBooks } = await import("../app/providers/vision.server");
  const cases: [{ status?: number; type?: string }, string][] = [
    [{ status: 401 }, "key_rejected"],
    [{ status: 403, type: "billing_error" }, "billing"],
    [{ status: 403, type: "permission_error" }, "key_rejected"],
    [{ status: 429 }, "rate_limited"],
    [{ status: 529 }, "overloaded"],
    [{ status: 500 }, "overloaded"],
    [{}, "unreachable"],
  ];
  for (const [thrown, kind] of cases) {
    create.mockRejectedValueOnce(Object.assign(new Error("boom"), thrown));
    const err = await extractBooks(image, { model: "claude-opus-5" }).catch((e) => e as { kind: string });
    expect(err.kind, `status=${thrown.status} type=${thrown.type}`).toBe(kind);
  }
});

test("extractBooks reports a refusal rather than an empty result", async () => {
  create.mockResolvedValue({ stop_reason: "refusal", content: [], usage: { input_tokens: 0, output_tokens: 0 } });
  const { extractBooks } = await import("../app/providers/vision.server");
  const err = await extractBooks(image, { model: "claude-opus-5" }).catch((e) => e as { kind: string });
  expect(err.kind).toBe("refused");
});

test("extractBooks reports a malformed payload as bad_response", async () => {
  create.mockResolvedValue({ stop_reason: "end_turn", content: [{ type: "text", text: "not json" }], usage: { input_tokens: 1, output_tokens: 1 } });
  const { extractBooks } = await import("../app/providers/vision.server");
  const err = await extractBooks(image, { model: "claude-opus-5" }).catch((e) => e as { kind: string });
  expect(err.kind).toBe("bad_response");
});

test("extractBooks drops entries with no usable title and coerces authors", async () => {
  create.mockResolvedValue(ok([
    { title: "Jhereg", authors: ["Steven Brust"] },
    { title: "   ", authors: ["Nobody"] },
    { title: "Yendi", authors: "not an array" },
  ]));
  const { extractBooks } = await import("../app/providers/vision.server");
  const out = await extractBooks(image, { model: "claude-opus-5" });
  expect(out.books).toEqual([
    { title: "Jhereg", authors: ["Steven Brust"] },
    { title: "Yendi", authors: [] },
  ]);
});

test("extractBooks caps the number of books returned", async () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ title: `Book ${i}`, authors: [] }));
  create.mockResolvedValue(ok(many));
  const { extractBooks } = await import("../app/providers/vision.server");
  const out = await extractBooks(image, { model: "claude-opus-5" });
  expect(out.books).toHaveLength(60);
});

test("FIXTURE_VISION returns canned books without calling the API", async () => {
  process.env.FIXTURE_VISION = "1";
  delete process.env.ANTHROPIC_API_KEY;
  const { extractBooks } = await import("../app/providers/vision.server");
  const out = await extractBooks(image, { model: "claude-opus-5" });
  expect(create).not.toHaveBeenCalled();
  expect(out.books.map((b) => b.title)).toEqual(["Dune", "Jhereg", "A Book Nobody Stocks"]);
  expect(out.usage.outputTokens).toBeGreaterThan(0);
});
```

- [ ] **Step 3: Run it to verify it fails**

Run: `npx vitest run tests/vision.test.ts`
Expected: FAIL — `Failed to resolve import "../app/providers/vision.server"`.

- [ ] **Step 4: Create `app/providers/vision.server.ts`**

```ts
import Anthropic from "@anthropic-ai/sdk";
import { anthropicApiKey, fixtureVision } from "../lib/config.server";
import type { VisionModel } from "../lib/vision-pricing";

export type ExtractedBook = { title: string; authors: string[] };
export type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";
export type VisionUsage = { model: VisionModel; inputTokens: number; outputTokens: number };
export type Extraction = { books: ExtractedBook[]; usage: VisionUsage };

export type VisionErrorKind =
  | "not_configured"
  | "key_rejected"
  | "billing"
  | "rate_limited"
  | "overloaded"
  | "unreachable"
  | "refused"
  | "bad_response";

/**
 * A scan that did not happen. Deliberately separate from the metadata-provider
 * outage vocabulary in ./outage — a cooling book provider degrades a result,
 * whereas this means there is no result at all.
 */
export class VisionError extends Error {
  constructor(readonly kind: VisionErrorKind, message: string, opts?: { cause: unknown }) {
    super(message, opts);
    this.name = "VisionError";
  }
}

/** Guards cost and the review list against a pathological response. */
const MAX_BOOKS = 60;
const TIMEOUT_MS = 60_000;

const SYSTEM = [
  "You identify books in photographs of book covers and bookshelves.",
  "Report only books you can actually read in the image. Do not guess a title from a",
  "partially visible spine, and do not add books you believe belong to a series alongside",
  "one you can see.",
  "If the author is not visible, return an empty authors array rather than inferring one:",
  "a wrong author is worse than a missing one, because it silently matches the wrong book.",
  "Transcribe titles as printed, including subtitles, without correcting them.",
].join(" ");

const SCHEMA = {
  type: "object",
  properties: {
    books: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          authors: { type: "array", items: { type: "string" } },
        },
        required: ["title", "authors"],
        additionalProperties: false,
      },
    },
  },
  required: ["books"],
  additionalProperties: false,
};

function classify(e: unknown): VisionError {
  const status = (e as { status?: number }).status;
  const type = (e as { type?: string }).type;
  if (status === 401) return new VisionError("key_rejected", "API key rejected", { cause: e });
  if (status === 403) {
    return type === "billing_error"
      ? new VisionError("billing", "Anthropic billing needs attention", { cause: e })
      : new VisionError("key_rejected", "API key lacks permission", { cause: e });
  }
  if (status === 429) return new VisionError("rate_limited", "rate limited", { cause: e });
  if (status !== undefined && status >= 500) {
    return new VisionError("overloaded", "the API is busy", { cause: e });
  }
  if (status === undefined) {
    return new VisionError("unreachable", `could not reach the API: ${e}`, { cause: e });
  }
  return new VisionError("bad_response", `unexpected API response: ${e}`, { cause: e });
}

/** Drops anything without a usable title; a missing author is fine, a fabricated one is not. */
function cleanBooks(raw: unknown): ExtractedBook[] {
  if (!Array.isArray(raw)) return [];
  const books: ExtractedBook[] = [];
  for (const entry of raw) {
    const title = typeof (entry as { title?: unknown })?.title === "string"
      ? ((entry as { title: string }).title).trim()
      : "";
    if (!title) continue;
    const rawAuthors = (entry as { authors?: unknown }).authors;
    const authors = Array.isArray(rawAuthors)
      ? rawAuthors.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : [];
    books.push({ title, authors });
    if (books.length === MAX_BOOKS) break;
  }
  return books;
}

const FIXTURE_BOOKS: ExtractedBook[] = [
  { title: "Dune", authors: ["Frank Herbert"] },
  { title: "Jhereg", authors: ["Steven Brust"] },
  { title: "A Book Nobody Stocks", authors: ["Nobody At All"] },
];

export async function extractBooks(
  image: { data: string; mediaType: ImageMediaType },
  opts: { model: VisionModel },
): Promise<Extraction> {
  if (fixtureVision()) {
    return {
      books: FIXTURE_BOOKS,
      usage: { model: opts.model, inputTokens: 1200, outputTokens: 120 },
    };
  }

  const apiKey = anthropicApiKey();
  if (!apiKey) {
    throw new VisionError("not_configured", "ANTHROPIC_API_KEY is not set");
  }

  const client = new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 1 });

  let res;
  try {
    res = await client.beta.messages.create({
      model: opts.model,
      max_tokens: 4096,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } },
          { type: "text", text: "List every book you can identify in this image." },
        ],
      }],
    });
  } catch (e) {
    throw classify(e);
  }

  if (res.stop_reason === "refusal") {
    throw new VisionError("refused", "the request was declined");
  }

  const text = res.content.find((b) => b.type === "text");
  if (!text || text.type !== "text") {
    throw new VisionError("bad_response", "no text block in the response");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text.text);
  } catch (e) {
    throw new VisionError("bad_response", "response was not valid JSON", { cause: e });
  }

  return {
    books: cleanBooks((payload as { books?: unknown }).books),
    usage: {
      model: opts.model,
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
    },
  };
}
```

- [ ] **Step 5: Run it to verify it passes**

Run: `npx vitest run tests/vision.test.ts && npm run typecheck`
Expected: PASS, 8 tests; typecheck clean with no casts beyond the `media_type` narrowing.

- [ ] **Step 6: Run the full suite**

Run: `npm test`
Expected: 349 baseline + 10 (Task 1) + 6 (Task 2) + 8 = 373 across 32 files.

- [ ] **Step 7: Commit**

```bash
git add package.json package-lock.json app/providers/vision.server.ts tests/vision.test.ts
git commit -m "feat: extract books from a photograph via the Anthropic API

Structured output guarantees a schema-valid payload; the prompt is written
against the failure that would actually corrupt the library, which is an
inferred author rather than a missing one. Failures classify into a typed
VisionError, kept separate from the metadata-provider outage vocabulary.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 4: Batch image columns

**Files:**
- Modify: `app/db/schema.ts` (`importBatch`, around line 123)
- Create: `drizzle/0007_*.sql` (generated)
- Test: `tests/db.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `importBatch.imagePath` (`text`, nullable), `importBatch.imageWidth` (`integer`, nullable), `importBatch.imageHeight` (`integer`, nullable).

- [ ] **Step 1: Write the failing test**

Append to `tests/db.test.ts`:

```ts
test("import_batch carries optional scan image metadata", () => {
  const db = createTestDb();
  const cols = db.$client.prepare("PRAGMA table_info(import_batch)").all() as { name: string }[];
  const names = cols.map((c) => c.name);
  expect(names).toContain("image_path");
  expect(names).toContain("image_width");
  expect(names).toContain("image_height");
});
```

If `createTestDb` is not already imported in that file, add `import { createTestDb } from "../app/db/client.server";`.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/db.test.ts`
Expected: FAIL — `expected [ ... ] to contain 'image_path'`.

- [ ] **Step 3: Add the columns to `app/db/schema.ts`**

In `importBatch`, after `status`:

```ts
export const importBatch = sqliteTable("import_batch", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  source: text("source").notNull(),
  status: text("status", { enum: ["created", "processing", "done"] }).notNull().default("created"),
  imagePath: text("image_path"),
  imageWidth: integer("image_width"),
  imageHeight: integer("image_height"),
  ...timestamps,
});
```

- [ ] **Step 4: Generate the migration**

Run: `npx drizzle-kit generate`
Expected: writes `drizzle/0007_<name>.sql` and appends to `drizzle/meta/_journal.json`.

Verify with `cat drizzle/0007_*.sql`. It must contain exactly these three statements and nothing else:

```sql
ALTER TABLE `import_batch` ADD `image_path` text;
ALTER TABLE `import_batch` ADD `image_width` integer;
ALTER TABLE `import_batch` ADD `image_height` integer;
```

If `drizzle-kit` prompts interactively, or the file contains any other statement, **stop and report BLOCKED** with the exact output — do not answer the prompt. Migrations apply automatically on database open via `migrate()` in `app/db/client.server.ts:18`, so there is no manual apply step.

- [ ] **Step 5: Run it to verify it passes**

Run: `npx vitest run tests/db.test.ts && npm run typecheck`
Expected: PASS; typecheck clean.

- [ ] **Step 6: Commit**

```bash
git add app/db/schema.ts drizzle/ tests/db.test.ts
git commit -m "feat: record the source image on a scanned import batch

Three nullable columns, NULL for every SJPL batch. The per-book bounding
box needs no column — it rides inside import_item.raw, which is already
the extraction record.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 5: Resolving an extracted book

**Files:**
- Modify: `app/lib/resolve.server.ts` (append)
- Test: `tests/resolve.test.ts`

**Interfaces:**
- Consumes: `type ExtractedBook` from `app/providers/vision.server`; `UnavailableProviders` from `app/providers/http.server`; `matchKey`, `normalizeCreatorName` from `app/lib/normalize`.
- Produces: `resolvePhotoRecord(book: ExtractedBook, providers: MetadataProvider[]): Promise<Resolution>` — the same `Resolution` union `resolveSjplRecord` returns, including the required `unavailable` field.

- [ ] **Step 1: Write the failing test**

Append to `tests/resolve.test.ts` (the file already defines a `fake(overrides)` helper and imports `ProviderUnavailableError`):

```ts
test("resolvePhotoRecord auto-matches an exact title and author", async () => {
  const { resolvePhotoRecord } = await import("../app/lib/resolve.server");
  const p = fake({ searchWorks: async () => [duneMessiah, dune] });
  const r = await resolvePhotoRecord({ title: "Dune", authors: ["Frank Herbert"] }, [p]);
  expect(r).toMatchObject({ kind: "auto", method: "title_author", candidate: { externalId: "W1" } });
  expect(r.unavailable).toEqual([]);
});

test("resolvePhotoRecord sends near matches to review", async () => {
  const { resolvePhotoRecord } = await import("../app/lib/resolve.server");
  const p = fake({ searchWorks: async () => [duneMessiah] });
  const r = await resolvePhotoRecord({ title: "Dune", authors: ["Frank Herbert"] }, [p]);
  expect(r.kind).toBe("needs_review");
});

test("resolvePhotoRecord is unresolved when nothing comes back", async () => {
  const { resolvePhotoRecord } = await import("../app/lib/resolve.server");
  const p = fake({ searchWorks: async () => [] });
  const r = await resolvePhotoRecord({ title: "A Book Nobody Stocks", authors: [] }, [p]);
  expect(r.kind).toBe("unresolved");
});

test("resolvePhotoRecord searches on title alone when no author was legible", async () => {
  const { resolvePhotoRecord } = await import("../app/lib/resolve.server");
  const seen: unknown[] = [];
  const p = fake({ searchWorks: async (q) => { seen.push(q); return [dune]; } });
  await resolvePhotoRecord({ title: "Dune", authors: [] }, [p]);
  expect(seen).toEqual([{ title: "Dune", author: undefined }]);
});

test("resolvePhotoRecord rejects a book with no usable title", async () => {
  const { resolvePhotoRecord } = await import("../app/lib/resolve.server");
  const r = await resolvePhotoRecord({ title: "   ", authors: [] }, [fake({})]);
  expect(r).toMatchObject({ kind: "unresolved", error: "no title" });
});

test("resolvePhotoRecord reports an unavailable provider", async () => {
  const { resolvePhotoRecord } = await import("../app/lib/resolve.server");
  const down = fake({
    name: "googlebooks",
    searchWorks: async () => { throw new ProviderUnavailableError("googlebooks", 30_000, "cooling"); },
  });
  const r = await resolvePhotoRecord({ title: "Dune", authors: ["Frank Herbert"] }, [down]);
  expect(r.kind).toBe("unresolved");
  expect(r.unavailable).toEqual([{ provider: "googlebooks", retryAfterMs: 30_000 }]);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/resolve.test.ts`
Expected: FAIL — `resolvePhotoRecord is not a function`.

- [ ] **Step 3: Append to `app/lib/resolve.server.ts`**

Add the type-only import at the top:

```ts
import type { ExtractedBook } from "../providers/vision.server";
```

Append:

```ts
/**
 * Resolve one book read off a photograph. Much simpler than the SJPL path: a spine
 * carries no ISBN, no `[videorecording]` marker, and none of SJPL's title grammar —
 * only a title and, if it was legible, an author.
 */
export async function resolvePhotoRecord(
  book: ExtractedBook,
  providers: MetadataProvider[],
): Promise<Resolution> {
  const unavailable = new UnavailableProviders();
  const title = book.title.trim();
  if (!title) return { kind: "unresolved", error: "no title", unavailable: [] };
  const author = book.authors[0] ? normalizeCreatorName(book.authors[0]) : undefined;

  let lastError: string | undefined;
  const candidates: WorkCandidate[] = [];
  for (const p of providers) {
    try {
      candidates.push(...(await p.searchWorks({ title, author })));
    } catch (e) {
      lastError = String(e);
      unavailable.record(e);
    }
  }

  const key = matchKey(title, author);
  const exact = candidates.find((c) => matchKey(c.title, c.authors[0]) === key);
  if (exact) {
    return { kind: "auto", candidate: exact, method: "title_author", unavailable: unavailable.list };
  }
  if (candidates.length) {
    return { kind: "needs_review", candidates: candidates.slice(0, 5), unavailable: unavailable.list };
  }
  return { kind: "unresolved", error: lastError, unavailable: unavailable.list };
}
```

Note there is no `mergeSeriesFromRecord` call: a photograph carries no series field to merge.

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run tests/resolve.test.ts && npm run typecheck`
Expected: PASS — the file's pre-existing tests plus six new ones; typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add app/lib/resolve.server.ts tests/resolve.test.ts
git commit -m "feat: resolve a book read off a photograph

Title plus author across the existing providers, returning the same
Resolution union as the SJPL path so the outage reporting comes free.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 6: Photo batches resolve without attaching

**Files:**
- Modify: `app/lib/import.server.ts` — `attachWork` (`:21-51`), `processBatch` (`:53-118`), `resolveItemWithCandidate` (`:120-132`)
- Test: `tests/import.test.ts`

**Interfaces:**
- Consumes: `resolvePhotoRecord` from `app/lib/resolve.server`; `type ExtractedBook` from `app/providers/vision.server`.
- Produces: `export type LibraryStatus` (derived from `upsertLibraryEntry`'s parameter, so a schema change breaks the build here rather than at runtime), and `resolveItemWithCandidate(db, itemId, candidate, opts?: { source?: "sjpl" | "vision"; libraryStatus?: LibraryStatus })` — defaults preserve today's `"sjpl"` / `"read"` behaviour exactly.

- [ ] **Step 1: Write the failing test**

Append to `tests/import.test.ts`:

```ts
import { importBatch } from "../app/db/schema";

/** Stages a photo batch the way Task 7's createBatchFromPhoto will. */
function stagePhotoBatch(db: ReturnType<typeof createTestDb>, books: { title: string; authors: string[] }[]) {
  const [batch] = db.insert(importBatch).values({ source: "photo" }).returning().all();
  for (const b of books) {
    db.insert(importItem).values({ batchId: batch.id, raw: JSON.stringify(b) }).run();
  }
  return batch.id;
}

test("a photo batch resolves without putting anything in the library", async () => {
  const db = createTestDb();
  const batchId = stagePhotoBatch(db, [{ title: "Dune", authors: ["Frank Herbert"] }]);
  const exact: WorkCandidate = {
    provider: "fake", externalId: "P-DUNE", title: "Dune", authors: ["Frank Herbert"], isbns: [],
  };
  const p: MetadataProvider = {
    name: "fake", async searchWorks() { return [exact]; }, async lookupByIsbn() { return null; },
  };

  const stats = await processBatch(db, batchId, [p]);

  // An exact match is recorded as a single pre-selected candidate, never as `auto`.
  expect(stats.auto).toBe(0);
  expect(stats.needsReview).toBe(1);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("needs_review");
  expect(JSON.parse(item.candidates!)).toEqual([exact]);
  expect(item.workId).toBeNull();
  expect(db.select().from(libraryEntry).all()).toHaveLength(0);
  expect(db.select().from(consumptionEvent).all()).toHaveLength(0);
});

test("a photo batch still reports an unresolvable book", async () => {
  const db = createTestDb();
  const batchId = stagePhotoBatch(db, [{ title: "A Book Nobody Stocks", authors: [] }]);
  const p: MetadataProvider = {
    name: "fake", async searchWorks() { return []; }, async lookupByIsbn() { return null; },
  };
  const stats = await processBatch(db, batchId, [p]);
  expect(stats.unresolved).toBe(1);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(item.status).toBe("unresolved");
});

test("an SJPL batch still attaches exact matches, unchanged", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromJsonl(db, jsonl);
  const stats = await processBatch(db, batchId, [provider]);
  expect(stats.auto).toBe(2);
  expect(db.select().from(libraryEntry).all()).toHaveLength(2);
  const [ev] = db.select().from(consumptionEvent).all();
  expect(ev.source).toBe("sjpl");
});

test("resolveItemWithCandidate honours an explicit source and library status", async () => {
  const db = createTestDb();
  const batchId = stagePhotoBatch(db, [{ title: "Jhereg", authors: ["Steven Brust"] }]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  const candidate: WorkCandidate = {
    provider: "fake", externalId: "P-JHEREG", title: "Jhereg", authors: ["Steven Brust"], isbns: [],
  };

  resolveItemWithCandidate(db, item.id, candidate, { source: "vision", libraryStatus: "want_to_read" });

  const [entry] = db.select().from(libraryEntry).all();
  expect(entry.status).toBe("want_to_read");
  const [ev] = db.select().from(consumptionEvent).all();
  expect(ev.source).toBe("vision");
});
```

Add `libraryEntry` and `consumptionEvent` to the existing `../app/db/schema` import in that file if they are not already there, and `WorkCandidate`/`MetadataProvider` to the `../app/providers/types` type import.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/import.test.ts`
Expected: FAIL — the photo batch is processed by `resolveSjplRecord`, so `stats.needsReview` is 0 and `resolveItemWithCandidate` rejects a fourth argument.

- [ ] **Step 3: Parameterise `attachWork` and `resolveItemWithCandidate`**

Add the imports at the top of `app/lib/import.server.ts`:

```ts
import { mergeSeriesFromRecord, resolvePhotoRecord, resolveSjplRecord, type SjplRecord } from "./resolve.server";
import type { ExtractedBook } from "../providers/vision.server";
import { upsertLibraryEntry } from "./catalog.server";
```

(`upsertLibraryEntry` is already imported; keep the existing import line and just extend the `./resolve.server` one.)

Add above `attachWork`:

```ts
/** Derived from the schema so a change to library_entry.status fails the build here. */
export type LibraryStatus = NonNullable<Parameters<typeof upsertLibraryEntry>[2]["status"]>;

/**
 * Where the row came from and how it should land in the library. SJPL keeps the
 * values it has always used; scanned books carry the user's per-book choice.
 */
type AttachOpts = { source: "sjpl" | "vision"; libraryStatus: LibraryStatus };
```

Change `attachWork`'s signature and its two hard-coded values:

```ts
function attachWork(
  db: Db,
  itemId: number,
  candidate: WorkCandidate,
  finalStatus: "auto" | "resolved",
  opts: AttachOpts,
  method?: string,
) {
  return db.transaction(() => {
    const { workId } = ingestCandidate(db, candidate);
    const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
    const isDuplicate = !!entry;
    if (!entry) upsertLibraryEntry(db, workId, { status: opts.libraryStatus });
    const [item] = db.select().from(importItem).where(eq(importItem.id, itemId)).all();
    let sourceOrdinal: number | undefined;
    try {
      const raw = JSON.parse(item.raw) as { record_num?: unknown };
      if (typeof raw.record_num === "number") sourceOrdinal = raw.record_num;
    } catch {
      // raw isn't JSON; no ordinal
    }
    addConsumptionEvent(db, workId, { source: opts.source, rawData: item.raw, sourceOrdinal });
    db.update(importItem).set({
      workId,
      status: finalStatus === "auto" && isDuplicate ? "duplicate" : finalStatus,
      method,
      unavailableProviders: null,
      updatedAt: new Date().toISOString(),
    }).where(eq(importItem.id, itemId)).run();
    return isDuplicate;
  });
}
```

Update `resolveItemWithCandidate` (`:120`):

```ts
export function resolveItemWithCandidate(
  db: Db,
  itemId: number,
  candidate: WorkCandidate,
  opts: { source?: "sjpl" | "vision"; libraryStatus?: LibraryStatus } = {},
): void {
  const [item] = db.select().from(importItem).where(eq(importItem.id, itemId)).all();
  let merged = candidate;
  if (item) {
    try {
      const record = JSON.parse(item.raw) as SjplRecord;
      merged = mergeSeriesFromRecord(candidate, record.series ?? []);
    } catch {
      // raw record isn't parseable JSON; fall back to the candidate as given
    }
  }
  attachWork(db, itemId, merged, "resolved", {
    source: opts.source ?? "sjpl",
    libraryStatus: opts.libraryStatus ?? "read",
  });
}
```

A photo item's `raw` has no `series` key, so `mergeSeriesFromRecord(candidate, [])` returns the candidate untouched — no branch needed.

- [ ] **Step 4: Dispatch on batch source in `processBatch`**

Inside `processBatch`, after the `jobRun` insert and before the pending query, read the batch:

```ts
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  const isPhoto = batch?.source === "photo";
```

Replace the body of the per-item `try` (currently `:70-100`) with:

```ts
      const resolution = isPhoto
        ? await resolvePhotoRecord(JSON.parse(item.raw) as ExtractedBook, providers)
        : await resolveSjplRecord(JSON.parse(item.raw) as SjplRecord, providers);
      const outage = resolution.unavailable.length
        ? JSON.stringify(resolution.unavailable.map((u) => u.provider))
        : null;
      if (resolution.kind === "auto" && !isPhoto) {
        const dup = attachWork(db, item.id, resolution.candidate, "auto", {
          source: "sjpl", libraryStatus: "read",
        }, resolution.method);
        dup ? stats.duplicate++ : stats.auto++;
      } else if (resolution.kind === "auto") {
        // Photo batches never attach: a confident match is written as a single
        // pre-selected candidate, and the user confirms it with a status.
        db.update(importItem).set({
          status: "needs_review",
          candidates: JSON.stringify([resolution.candidate]),
          unavailableProviders: outage,
        }).where(eq(importItem.id, item.id)).run();
        stats.needsReview++;
        if (outage) stats.degraded++;
      } else if (resolution.kind === "needs_review") {
        db.update(importItem).set({
          status: "needs_review",
          candidates: JSON.stringify(resolution.candidates),
          unavailableProviders: outage,
        }).where(eq(importItem.id, item.id)).run();
        stats.needsReview++;
        if (outage) stats.degraded++;
      } else if (outage) {
        // Not a real miss — a provider was down. Leave it pending so a later run retries it.
        db.update(importItem).set({
          unavailableProviders: outage,
          updatedAt: new Date().toISOString(),
        }).where(eq(importItem.id, item.id)).run();
        stats.requeued++;
      } else {
        db.update(importItem).set({
          status: "unresolved",
          error: resolution.error ?? null,
          unavailableProviders: null,
        }).where(eq(importItem.id, item.id)).run();
        stats.unresolved++;
      }
```

The outer `catch`, the batch/`jobRun` completion writes, and `skipItem`/`retryItem` are unchanged.

- [ ] **Step 5: Run it to verify it passes**

Run: `npx vitest run tests/import.test.ts && npm run typecheck`
Expected: PASS — all fourteen pre-existing tests plus four new ones; typecheck clean.

- [ ] **Step 6: Run the full suite**

Run: `npm test`
Expected: no drop; every pre-existing import and route test still green.

- [ ] **Step 7: Commit**

```bash
git add app/lib/import.server.ts tests/import.test.ts
git commit -m "feat: photo batches resolve without entering the library

processBatch dispatches its resolver on batch source, and for photo
batches records candidates without attaching — nothing may land in the
library before the user picks a status. attachWork's source and library
status become parameters; SJPL callers pass the values it hard-coded.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 7: Scan batches, cost recording, and bulk add

**Files:**
- Create: `app/lib/scan.server.ts`
- Test: `tests/scan.test.ts`

**Interfaces:**
- Consumes: `type ExtractedBook`, `type VisionUsage` from `app/providers/vision.server`; `PRICES`, `actualCost` from `app/lib/vision-pricing`; `scansDir()` from `app/lib/config.server`; `resolveItemWithCandidate` from `app/lib/import.server`.
- Produces: `type VisionRunSummary`, `createBatchFromPhoto(db, books, image): { batchId: number; bookCount: number }`, `recordVisionUsage(db, usage, books): void`, `totalVisionSpend(db): { usd: number; scans: number; since: string | null }`, `scanBatch(db, batchId)`, `addScannedBooks(db, batchId, choices): number`.

- [ ] **Step 1: Write the failing test**

Create `tests/scan.test.ts`:

```ts
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { consumptionEvent, importBatch, importItem, jobRun, libraryEntry } from "../app/db/schema";
import { processBatch } from "../app/lib/import.server";
import {
  addScannedBooks, createBatchFromPhoto, recordVisionUsage, scanBatch, totalVisionSpend,
} from "../app/lib/scan.server";
import type { MetadataProvider, WorkCandidate } from "../app/providers/types";

beforeEach(() => {
  process.env.SCANS_DIR = mkdtempSync(join(tmpdir(), "scans-"));
});
afterEach(() => {
  delete process.env.SCANS_DIR;
});

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const image = { bytes: jpeg, width: 2576, height: 1932 };

const dune: WorkCandidate = {
  provider: "fake", externalId: "S-DUNE", title: "Dune", authors: ["Frank Herbert"], isbns: [],
};
const provider: MetadataProvider = {
  name: "fake",
  async searchWorks({ title }) { return title === "Dune" ? [dune] : []; },
  async lookupByIsbn() { return null; },
};

test("createBatchFromPhoto stores the image and one item per book", () => {
  const db = createTestDb();
  const { batchId, bookCount } = createBatchFromPhoto(db, [
    { title: "Dune", authors: ["Frank Herbert"] },
    { title: "Jhereg", authors: ["Steven Brust"] },
  ], image);

  expect(bookCount).toBe(2);
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  expect(batch.source).toBe("photo");
  expect(batch.imageWidth).toBe(2576);
  expect(batch.imageHeight).toBe(1932);
  // Filename derives from the batch id, never from anything the user supplied.
  expect(batch.imagePath).toBe(join(process.env.SCANS_DIR!, `${batchId}.jpg`));
  expect(readFileSync(batch.imagePath!)).toEqual(jpeg);

  const items = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();
  expect(items).toHaveLength(2);
  expect(JSON.parse(items[0].raw)).toEqual({ title: "Dune", authors: ["Frank Herbert"] });
});

test("createBatchFromPhoto refuses an empty extraction", () => {
  const db = createTestDb();
  expect(() => createBatchFromPhoto(db, [], image)).toThrow(/no books/);
  expect(db.select().from(importBatch).all()).toHaveLength(0);
});

test("recordVisionUsage stores the price snapshot alongside the tokens", () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-opus-5", inputTokens: 4784, outputTokens: 1102 }, 14);
  const [run] = db.select().from(jobRun).all();
  expect(run.type).toBe("vision_scan");
  expect(run.status).toBe("done");
  expect(JSON.parse(run.summary!)).toEqual({
    model: "claude-opus-5",
    inputTokens: 4784,
    outputTokens: 1102,
    inputPricePerMTok: 5,
    outputPricePerMTok: 25,
    books: 14,
  });
});

test("totalVisionSpend sums using each run's own recorded prices", () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-opus-5", inputTokens: 1_000_000, outputTokens: 0 }, 1);
  recordVisionUsage(db, { model: "claude-haiku-4-5", inputTokens: 1_000_000, outputTokens: 0 }, 1);
  const total = totalVisionSpend(db);
  expect(total.scans).toBe(2);
  expect(total.usd).toBeCloseTo(6, 10); // $5 at Opus rates + $1 at Haiku rates
  expect(total.since).not.toBeNull();
});

test("totalVisionSpend ignores an unparseable summary rather than throwing", () => {
  const db = createTestDb();
  recordVisionUsage(db, { model: "claude-opus-5", inputTokens: 1_000_000, outputTokens: 0 }, 1);
  db.insert(jobRun).values({ type: "vision_scan", status: "done", summary: "{not json" }).run();
  const total = totalVisionSpend(db);
  expect(total.scans).toBe(1);
  expect(total.usd).toBeCloseTo(5, 10);
});

test("totalVisionSpend is zero on a fresh database", () => {
  const db = createTestDb();
  expect(totalVisionSpend(db)).toEqual({ usd: 0, scans: 0, since: null });
});

test("scanBatch returns the batch with its items and parsed extraction", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, batchId, [provider]);

  const out = scanBatch(db, batchId)!;
  expect(out.batch.imageWidth).toBe(2576);
  expect(out.items).toHaveLength(1);
  expect(out.items[0].book).toEqual({ title: "Dune", authors: ["Frank Herbert"] });
  expect(out.items[0].candidates).toEqual([dune]);
});

test("scanBatch returns null for an unknown batch", () => {
  const db = createTestDb();
  expect(scanBatch(db, 999999)).toBeNull();
});

test("addScannedBooks applies the per-book status and records a vision event", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, batchId, [provider]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();

  const added = addScannedBooks(db, batchId, [
    { itemId: item.id, candidateIndex: 0, status: "want_to_read" },
  ]);

  expect(added).toBe(1);
  const [entry] = db.select().from(libraryEntry).all();
  expect(entry.status).toBe("want_to_read");
  const [ev] = db.select().from(consumptionEvent).all();
  expect(ev.source).toBe("vision");
});

test("addScannedBooks rejects an item from another batch and writes nothing", async () => {
  const db = createTestDb();
  const mine = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  const theirs = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, theirs.batchId, [provider]);
  const [foreign] = db.select().from(importItem).where(eq(importItem.batchId, theirs.batchId)).all();

  expect(() => addScannedBooks(db, mine.batchId, [
    { itemId: foreign.id, candidateIndex: 0, status: "read" },
  ])).toThrow(/batch/);
  expect(db.select().from(libraryEntry).all()).toHaveLength(0);
});

test("addScannedBooks rejects a bad status and a bad candidate index", async () => {
  const db = createTestDb();
  const { batchId } = createBatchFromPhoto(db, [{ title: "Dune", authors: ["Frank Herbert"] }], image);
  await processBatch(db, batchId, [provider]);
  const [item] = db.select().from(importItem).where(eq(importItem.batchId, batchId)).all();

  expect(() => addScannedBooks(db, batchId, [
    { itemId: item.id, candidateIndex: 0, status: "on_the_shelf" },
  ])).toThrow(/status/);
  expect(() => addScannedBooks(db, batchId, [
    { itemId: item.id, candidateIndex: 7, status: "read" },
  ])).toThrow(/candidate/);
  expect(db.select().from(libraryEntry).all()).toHaveLength(0);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/scan.test.ts`
Expected: FAIL — `Failed to resolve import "../app/lib/scan.server"`.

- [ ] **Step 3: Create `app/lib/scan.server.ts`**

```ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { importBatch, importItem, jobRun } from "../db/schema";
import type { ExtractedBook, VisionUsage } from "../providers/vision.server";
import type { WorkCandidate } from "../providers/types";
import { scansDir } from "./config.server";
import { resolveItemWithCandidate, type LibraryStatus } from "./import.server";
import { actualCost, PRICES } from "./vision-pricing";

const LIBRARY_STATUSES = [
  "want_to_read", "in_progress", "read", "abandoned", "excluded",
] as const satisfies readonly LibraryStatus[];

/** Same shape as FOLLOW_STATUSES's guard in _app.series_.$id.tsx. */
function isLibraryStatus(v: string): v is LibraryStatus {
  return (LIBRARY_STATUSES as readonly string[]).includes(v);
}

/**
 * What a scan cost. The per-MTok prices are stored alongside the token counts on
 * purpose: recomputing history against a later price-table edit would silently
 * rewrite what was actually spent.
 */
export type VisionRunSummary = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  inputPricePerMTok: number;
  outputPricePerMTok: number;
  books: number;
};

export function createBatchFromPhoto(
  db: Db,
  books: ExtractedBook[],
  image: { bytes: Buffer; width: number; height: number },
): { batchId: number; bookCount: number } {
  if (!books.length) throw new Error("no books to stage");
  const [batch] = db.insert(importBatch).values({ source: "photo" }).returning().all();

  // The filename derives from the batch id, never from anything the user supplied.
  const dir = scansDir();
  mkdirSync(dir, { recursive: true });
  const imagePath = join(dir, `${batch.id}.jpg`);
  writeFileSync(imagePath, image.bytes);

  db.update(importBatch).set({
    imagePath, imageWidth: image.width, imageHeight: image.height,
  }).where(eq(importBatch.id, batch.id)).run();

  for (const book of books) {
    db.insert(importItem).values({ batchId: batch.id, raw: JSON.stringify(book) }).run();
  }
  return { batchId: batch.id, bookCount: books.length };
}

export function recordVisionUsage(db: Db, usage: VisionUsage, books: number): void {
  const prices = PRICES[usage.model];
  const summary: VisionRunSummary = {
    model: usage.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    inputPricePerMTok: prices.input,
    outputPricePerMTok: prices.output,
    books,
  };
  db.insert(jobRun).values({
    type: "vision_scan",
    status: "done",
    summary: JSON.stringify(summary),
    finishedAt: new Date().toISOString(),
  }).run();
}

export function totalVisionSpend(db: Db): { usd: number; scans: number; since: string | null } {
  const rows = db.$client.prepare(
    `SELECT summary, started_at FROM job_run
     WHERE type = 'vision_scan' AND status = 'done' AND summary IS NOT NULL
     ORDER BY started_at, id`,
  ).all() as { summary: string; started_at: string }[];

  let usd = 0;
  let scans = 0;
  let since: string | null = null;
  for (const row of rows) {
    let s: VisionRunSummary;
    try {
      s = JSON.parse(row.summary) as VisionRunSummary;
    } catch {
      continue; // an unparseable summary is not worth failing the whole page over
    }
    usd += actualCost(
      { inputTokens: s.inputTokens, outputTokens: s.outputTokens },
      { input: s.inputPricePerMTok, output: s.outputPricePerMTok },
    );
    scans++;
    since ??= row.started_at;
  }
  return { usd, scans, since };
}

export type ScanItem = {
  id: number;
  status: string;
  book: ExtractedBook;
  candidates: WorkCandidate[];
};

export function scanBatch(db: Db, batchId: number): {
  batch: typeof importBatch.$inferSelect;
  items: ScanItem[];
} | null {
  const [batch] = db.select().from(importBatch).where(eq(importBatch.id, batchId)).all();
  if (!batch || batch.source !== "photo") return null;
  const items = db.select().from(importItem)
    .where(eq(importItem.batchId, batchId)).all()
    .map((i) => {
      let book: ExtractedBook;
      try {
        book = JSON.parse(i.raw) as ExtractedBook;
      } catch {
        book = { title: i.raw.slice(0, 80), authors: [] };
      }
      let candidates: WorkCandidate[];
      try {
        candidates = i.candidates ? (JSON.parse(i.candidates) as WorkCandidate[]) : [];
      } catch {
        candidates = [];
      }
      return { id: i.id, status: i.status, book, candidates };
    });
  return { batch, items };
}

export function addScannedBooks(
  db: Db,
  batchId: number,
  choices: { itemId: number; candidateIndex: number; status: string }[],
): number {
  return db.transaction(() => {
    let added = 0;
    for (const choice of choices) {
      if (!isLibraryStatus(choice.status)) throw new Error(`bad status: ${choice.status}`);
      const [item] = db.select().from(importItem)
        .where(and(eq(importItem.id, choice.itemId), eq(importItem.batchId, batchId))).all();
      if (!item) throw new Error("item does not belong to this batch");
      const candidates = JSON.parse(item.candidates ?? "[]") as WorkCandidate[];
      const candidate = candidates[choice.candidateIndex];
      if (!candidate) throw new Error(`bad candidate index: ${choice.candidateIndex}`);
      // Nested transaction: resolveItemWithCandidate opens its own, which better-sqlite3
      // handles as a savepoint. Same shape as addReleasesToSeries in releases.server.ts.
      resolveItemWithCandidate(db, item.id, candidate, {
        source: "vision",
        libraryStatus: choice.status, // narrowed by isLibraryStatus above
      });
      added++;
    }
    return added;
  });
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run tests/scan.test.ts && npm run typecheck`
Expected: PASS, 11 tests; typecheck clean.

- [ ] **Step 5: Run the full suite**

Run: `npm test`
Expected: 349 baseline + 10 + 6 + 8 + 1 + 6 + 4 + 11 = **395 across 33 files**. No pre-existing test may fail.

- [ ] **Step 6: Commit**

```bash
git add app/lib/scan.server.ts tests/scan.test.ts
git commit -m "feat: stage, price, and confirm a scanned batch

createBatchFromPhoto persists the resized image beside the database and
stages one item per extracted book. Cost records carry their own price
snapshot so a later table edit cannot rewrite history. addScannedBooks
validates batch ownership, candidate index, and status before anything
reaches the library.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Verification

After Task 7, before opening a PR:

- [ ] `npm test` — 395 passing across 33 files
- [ ] `npm run typecheck` — clean, with no `@ts-expect-error` or `as any` anywhere in the new code
- [ ] `npx playwright test` — the five existing specs still pass (a worktree needs its own `npm ci` first; the first run in a fresh worktree may time out on cold-start compilation — re-run before investigating)
- [ ] `cat drizzle/0007_*.sql` — exactly three `ALTER TABLE` statements
- [ ] Migration applies to a **copy** of the real database: record `shasum -a 256 data/app.db` first, copy it, open it through `getDb()` with `DATABASE_PATH` pointed at the copy, confirm the three columns exist and `PRAGMA integrity_check` is `ok`, then delete the copy and confirm the original's checksum is unchanged
- [ ] `grep -rn "sk-ant" app/ tests/` returns nothing outside `tests/vision.test.ts`'s fixture value

## Not in this plan

Slice 1b covers the `/scan` and `/scan/:batchId` routes, the browser-side canvas resize, the model
picker, the estimate and running-total display, the six error messages, the e2e spec, and the README
note that photographs are sent to the Anthropic API. Nothing in Slice 1a is reachable from the UI —
that is expected, and is the cost of splitting here.
