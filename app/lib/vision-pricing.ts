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
