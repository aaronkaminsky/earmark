import Anthropic from "@anthropic-ai/sdk";
import { anthropicApiKey, fixtureVision } from "../lib/config.server";
import { isVisionModel, type VisionModel } from "../lib/vision-pricing";

export type ExtractedBook = { title: string; authors: string[] };
export type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";
/**
 * `model` is whichever model actually served the response — usually the one
 * requested, but a server-side fallback (Opus 5 only, see extractBooks) can serve
 * from a different model. When that served model isn't one of ours to price,
 * `model` is undefined and `servedBy` carries its name for the record.
 */
export type VisionUsage =
  | { model: VisionModel; servedBy?: undefined; inputTokens: number; outputTokens: number }
  | { model?: undefined; servedBy: string; inputTokens: number; outputTokens: number };
export type Extraction = { books: ExtractedBook[]; usage: VisionUsage };

export type VisionErrorKind =
  | "not_configured"
  | "key_rejected"
  | "billing"
  | "rate_limited"
  | "overloaded"
  | "unreachable"
  | "refused"
  | "truncated"
  | "bad_response";

/**
 * A scan that did not happen. Deliberately separate from the metadata-provider
 * outage vocabulary in ./outage — a cooling book provider degrades a result,
 * whereas this means there is no result at all.
 */
export class VisionError extends Error {
  constructor(
    readonly kind: VisionErrorKind,
    message: string,
    opts?: { cause?: unknown; usage?: VisionUsage },
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "VisionError";
    this.usage = opts?.usage;
  }
  readonly usage?: VisionUsage;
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

/**
 * Attributes usage to whichever model actually served the response — usually the
 * one requested, but a server-side fallback (Opus 5 only) can serve from a
 * different model. A served model outside our allowlist has no price to attach.
 */
function usageFrom(res: {
  model: string;
  usage: { input_tokens: number; output_tokens: number };
}): VisionUsage {
  const inputTokens = res.usage.input_tokens;
  const outputTokens = res.usage.output_tokens;
  return isVisionModel(res.model)
    ? { model: res.model, inputTokens, outputTokens }
    : { servedBy: res.model, inputTokens, outputTokens };
}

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

  // Server-side refusal fallback is specified around Opus-tier models, and the
  // requested model must have the fallback in its allowed_fallback_models. There is
  // no documented fallback routing for claude-sonnet-5 or claude-haiku-4-5, so these
  // params are sent only for Opus 5 rather than risk a 400 that would misread as a
  // generic bad_response.
  const fallbackParams = opts.model === "claude-opus-5"
    ? { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const }
    : {};

  // output_config.effort errors on claude-haiku-4-5 — it's supported on the Opus/Sonnet
  // 5 tier, not Haiku. `format` is still required for all three models: structured
  // outputs are supported on Haiku 4.5 too, and the JSON schema is what makes the
  // response parseable.
  const effortParams = opts.model === "claude-opus-5" || opts.model === "claude-sonnet-5"
    ? { effort: "low" as const }
    : {};

  let res;
  try {
    res = await client.beta.messages.create({
      model: opts.model,
      max_tokens: 4096,
      ...fallbackParams,
      output_config: { ...effortParams, format: { type: "json_schema", schema: SCHEMA } },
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

  const usage = usageFrom(res);

  if (res.stop_reason === "refusal") {
    throw new VisionError("refused", "the request was declined", { usage });
  }

  if (res.stop_reason === "max_tokens") {
    throw new VisionError(
      "truncated",
      "the response was cut off before it finished; photograph a narrower section of shelf and try again",
      { usage },
    );
  }

  const text = res.content.find((b) => b.type === "text");
  if (!text || text.type !== "text") {
    throw new VisionError("bad_response", "no text block in the response", { usage });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text.text);
  } catch (e) {
    throw new VisionError("bad_response", "response was not valid JSON", { cause: e, usage });
  }

  if (typeof payload !== "object" || payload === null) {
    throw new VisionError("bad_response", "response JSON was not an object", { usage });
  }

  return {
    books: cleanBooks((payload as { books?: unknown }).books),
    usage,
  };
}
