import { afterEach, beforeEach, expect, test, vi } from "vitest";

const create = vi.fn();

vi.mock("@anthropic-ai/sdk", () => ({
  // Regular `function`, not an arrow function: the real SDK's default export is an
  // ES6 class invoked with `new Anthropic(...)`, and Vitest 4's `new` support for a
  // mock calls `Reflect.construct` on the implementation, which throws unconditionally
  // for arrow functions (they are never constructible, per spec) regardless of what
  // they'd return.
  default: vi.fn(function () { return { beta: { messages: { create } } }; }),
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

function ok(
  books: unknown,
  usage = { input_tokens: 4784, output_tokens: 900 },
  model = "claude-opus-5-6",
) {
  return {
    stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify({ books }) }],
    usage,
    model,
  };
}

test("extractBooks sends the image and returns the parsed books with usage", async () => {
  create.mockResolvedValue(
    ok([{ title: "Dune", authors: ["Frank Herbert"] }], undefined, "claude-sonnet-5-6"),
  );
  const { extractBooks } = await import("../app/providers/vision.server");

  const out = await extractBooks(image, { model: "claude-sonnet-5-6" });

  expect(out.books).toEqual([{ title: "Dune", authors: ["Frank Herbert"] }]);
  expect(out.usage).toEqual({ model: "claude-sonnet-5-6", inputTokens: 4784, outputTokens: 900 });

  const params = create.mock.calls[0][0];
  expect(params.model).toBe("claude-sonnet-5-6");
  expect(params.output_config.format.type).toBe("json_schema");
  expect(params.output_config.effort).toBe("low");
  const imageBlock = params.messages[0].content.find((b: any) => b.type === "image");
  expect(imageBlock.source).toMatchObject({ type: "base64", media_type: "image/jpeg", data: "AAAA" });
});

test("extractBooks sends the server-side fallback for Opus 5.6 and Sonnet 5.6, never for Haiku 5.5", async () => {
  create.mockResolvedValue(ok([]));
  const { extractBooks } = await import("../app/providers/vision.server");

  await extractBooks(image, { model: "claude-opus-5-6" });
  await extractBooks(image, { model: "claude-sonnet-5-6" });
  for (const params of [create.mock.calls[0][0], create.mock.calls[1][0]]) {
    expect(params.fallbacks).toBe("default");
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"]);
  }

  await extractBooks(image, { model: "claude-haiku-5-5" });
  const haikuParams = create.mock.calls[2][0];
  expect(haikuParams).not.toHaveProperty("fallbacks");
  expect(haikuParams).not.toHaveProperty("betas");
});

test("extractBooks sends low effort and the JSON format for every model", async () => {
  create.mockResolvedValue(ok([]));
  const { extractBooks } = await import("../app/providers/vision.server");

  for (const [i, model] of (["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"] as const).entries()) {
    await extractBooks(image, { model });
    const params = create.mock.calls[i][0];
    expect(params.output_config).toHaveProperty("format");
    expect(params.output_config).toHaveProperty("effort", "low");
  }
});

test("extractBooks rejects with not_configured before calling the API", async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const { extractBooks, VisionError } = await import("../app/providers/vision.server");
  const err = (await extractBooks(image, { model: "claude-opus-5-6" }).catch((e) => e)) as InstanceType<typeof VisionError>;
  expect(err.kind).toBe("not_configured");
  expect(create).not.toHaveBeenCalled();
  expect(err.usage).toBeUndefined();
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
    const err = (await extractBooks(image, { model: "claude-opus-5-6" }).catch((e) => e)) as { kind: string };
    expect(err.kind, `status=${thrown.status} type=${thrown.type}`).toBe(kind);
  }
});

test("extractBooks reports a truncated response with actionable guidance", async () => {
  create.mockResolvedValue({
    stop_reason: "max_tokens",
    content: [{ type: "text", text: "{\"books\":[" }],
    usage: { input_tokens: 4784, output_tokens: 4096 },
    model: "claude-opus-5-6",
  });
  const { extractBooks } = await import("../app/providers/vision.server");
  const err = (await extractBooks(image, { model: "claude-opus-5-6" }).catch((e) => e)) as {
    kind: string;
    message: string;
    usage?: { model?: string; inputTokens: number; outputTokens: number };
  };
  expect(err.kind).toBe("truncated");
  expect(err.message).toMatch(/narrower section/);
  expect(err.usage).toEqual({ model: "claude-opus-5-6", inputTokens: 4784, outputTokens: 4096 });
});

test("extractBooks reports a response with no text block as bad_response", async () => {
  create.mockResolvedValue({
    stop_reason: "end_turn",
    content: [{ type: "tool_use", id: "x", name: "n", input: {} }],
    usage: { input_tokens: 1, output_tokens: 1 },
    model: "claude-opus-5-6",
  });
  const { extractBooks } = await import("../app/providers/vision.server");
  const err = (await extractBooks(image, { model: "claude-opus-5-6" }).catch((e) => e)) as { kind: string };
  expect(err.kind).toBe("bad_response");
});

test("extractBooks reports a refusal rather than an empty result", async () => {
  create.mockResolvedValue({
    stop_reason: "refusal", content: [], usage: { input_tokens: 0, output_tokens: 0 },
    model: "claude-opus-5-6",
  });
  const { extractBooks } = await import("../app/providers/vision.server");
  const err = (await extractBooks(image, { model: "claude-opus-5-6" }).catch((e) => e)) as { kind: string };
  expect(err.kind).toBe("refused");
});

test("extractBooks discards output that stopped without matching the schema, even when it parses", async () => {
  create.mockResolvedValue({
    ...ok([{ title: "Half a Sh", authors: [] }]), stop_reason: "schema_enforcement_failed",
  });
  const { extractBooks } = await import("../app/providers/vision.server");
  const err = (await extractBooks(image, { model: "claude-opus-5-6" }).catch((e) => e)) as { kind: string; usage?: unknown };
  expect(err.kind).toBe("bad_response");
  // Such a response is billed, so its cost must reach the total.
  expect(err.usage).toEqual({ model: "claude-opus-5-6", inputTokens: 4784, outputTokens: 900 });
});

test("extractBooks reports a malformed payload as bad_response", async () => {
  create.mockResolvedValue({
    stop_reason: "end_turn", content: [{ type: "text", text: "not json" }], usage: { input_tokens: 1, output_tokens: 1 },
    model: "claude-opus-5-6",
  });
  const { extractBooks } = await import("../app/providers/vision.server");
  const err = (await extractBooks(image, { model: "claude-opus-5-6" }).catch((e) => e)) as { kind: string };
  expect(err.kind).toBe("bad_response");
});

test("extractBooks reports valid JSON that is not an object as bad_response", async () => {
  create.mockResolvedValue({
    stop_reason: "end_turn",
    content: [{ type: "text", text: "null" }],
    usage: { input_tokens: 1, output_tokens: 1 },
    model: "claude-opus-5-6",
  });
  const { extractBooks } = await import("../app/providers/vision.server");
  const err = (await extractBooks(image, { model: "claude-opus-5-6" }).catch((e) => e)) as { kind: string };
  expect(err.kind).toBe("bad_response");
});

test("extractBooks drops entries with no usable title and coerces authors", async () => {
  create.mockResolvedValue(ok([
    { title: "Jhereg", authors: ["Steven Brust"] },
    { title: "   ", authors: ["Nobody"] },
    { title: "Yendi", authors: "not an array" },
  ]));
  const { extractBooks } = await import("../app/providers/vision.server");
  const out = await extractBooks(image, { model: "claude-opus-5-6" });
  expect(out.books).toEqual([
    { title: "Jhereg", authors: ["Steven Brust"] },
    { title: "Yendi", authors: [] },
  ]);
});

test("extractBooks caps the number of books returned", async () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ title: `Book ${i}`, authors: [] }));
  create.mockResolvedValue(ok(many));
  const { extractBooks } = await import("../app/providers/vision.server");
  const out = await extractBooks(image, { model: "claude-opus-5-6" });
  expect(out.books).toHaveLength(60);
});

test("FIXTURE_VISION returns canned books without calling the API", async () => {
  process.env.FIXTURE_VISION = "1";
  delete process.env.ANTHROPIC_API_KEY;
  const { extractBooks } = await import("../app/providers/vision.server");
  const out = await extractBooks(image, { model: "claude-opus-5-6" });
  expect(create).not.toHaveBeenCalled();
  expect(out.books.map((b) => b.title)).toEqual(["Dune", "Jhereg", "A Book Nobody Stocks"]);
  expect(out.usage.outputTokens).toBeGreaterThan(0);
});
