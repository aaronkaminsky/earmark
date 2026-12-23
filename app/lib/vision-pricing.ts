/**
 * The models a scan can use, best first; the first is the default. When a new one comes out, change its id, label
 * and prices here, and read its migration guide for changes to the request in vision.server.ts.
 *
 * Prices are list prices in USD per million tokens, as of 2026-12-23.
 * https://platform.claude.com/docs/en/about-claude/pricing
 * Haiku 5.5's rate is for prompts of 100K tokens or fewer ($0.50/$2.50 above); a scan is one image and a short
 * prompt, far below that.
 *
 * imageTokenCap: all three are in the high-resolution tier (Claude 4.7 and later), 2576px and 4784 tokens.
 */
const MODELS = [
  { name: "opus", id: "claude-opus-5-6", label: "Opus 5.6", prices: { input: 4, output: 20 }, imageTokenCap: 4784 },
  { name: "sonnet", id: "claude-sonnet-5-6", label: "Sonnet 5.6", prices: { input: 2, output: 10 }, imageTokenCap: 4784 },
  { name: "haiku", id: "claude-haiku-5-5", label: "Haiku 5.5", prices: { input: 0.1, output: 0.5 }, imageTokenCap: 4784 },
] as const;

export type VisionModel = (typeof MODELS)[number]["id"];
export const VISION_MODELS: readonly VisionModel[] = MODELS.map((m) => m.id);
export const DEFAULT_VISION_MODEL: VisionModel = MODELS[0].id;

const byId = <T>(pick: (m: (typeof MODELS)[number]) => T) =>
  Object.fromEntries(MODELS.map((m) => [m.id, pick(m)])) as Record<VisionModel, T>;
export const PRICES = byId<{ input: number; output: number }>((m) => m.prices);
export const MODEL_LABELS = byId<string>((m) => m.label);
const IMAGE_TOKEN_CAP = byId<number>((m) => m.imageTokenCap);

export function isVisionModel(v: string): v is VisionModel {
  return (VISION_MODELS as readonly string[]).includes(v);
}

/** The model a setting names: "sonnet", or any Sonnet's id, is the Sonnet listed above. Null when it names none. */
export function visionModelNamed(v: string): VisionModel | null {
  const name = v.trim().toLowerCase();
  return MODELS.find((m) => name === m.name || name.startsWith(`claude-${m.name}-`))?.id ?? null;
}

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
