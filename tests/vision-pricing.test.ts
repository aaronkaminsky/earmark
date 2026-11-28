import { expect, test } from "vitest";
import {
  actualCost, estimateCost, formatUsd, imageTokens, isVisionModel, PRICES, VISION_MODELS,
} from "../app/lib/vision-pricing";

test("the allowlist is exactly the three supported models", () => {
  expect([...VISION_MODELS]).toEqual(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
  expect(isVisionModel("claude-opus-5-5")).toBe(true);
  expect(isVisionModel("claude-3-opus-20240229")).toBe(false);
  expect(isVisionModel("")).toBe(false);
});

test("prices are the list prices", () => {
  expect(PRICES["claude-opus-5-5"]).toEqual({ input: 4, output: 20 });
  expect(PRICES["claude-sonnet-5-5"]).toEqual({ input: 2, output: 10 });
  // Haiku 5.5's rate for prompts of 100K tokens or fewer, which every scan is.
  expect(PRICES["claude-haiku-5-5"]).toEqual({ input: 0.1, output: 0.5 });
});

test("imageTokens scales with area below the cap", () => {
  // 750px^2 per token: a 750x1000 image is 750000/750 = 1000 tokens.
  expect(imageTokens(750, 1000, "claude-opus-5-5")).toBe(1000);
});

test("imageTokens is capped at the high-resolution tier's 4784 for every model", () => {
  // A full 2576px-long-edge photo is far above the cap.
  expect(imageTokens(2576, 1932, "claude-opus-5-5")).toBe(4784);
  expect(imageTokens(2576, 1932, "claude-sonnet-5-5")).toBe(4784);
  expect(imageTokens(2576, 1932, "claude-haiku-5-5")).toBe(4784);
});

test("imageTokens is zero for degenerate dimensions", () => {
  expect(imageTokens(0, 1000, "claude-opus-5-5")).toBe(0);
  expect(imageTokens(-5, 1000, "claude-opus-5-5")).toBe(0);
});

test("estimateCost returns a range, low below high", () => {
  const e = estimateCost(2576, 1932, "claude-opus-5-5");
  expect(e.low).toBeGreaterThan(0);
  expect(e.high).toBeGreaterThan(e.low);
});

test("estimateCost orders the models by price for the same image", () => {
  const opus = estimateCost(2576, 1932, "claude-opus-5-5");
  const sonnet = estimateCost(2576, 1932, "claude-sonnet-5-5");
  const haiku = estimateCost(2576, 1932, "claude-haiku-5-5");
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
