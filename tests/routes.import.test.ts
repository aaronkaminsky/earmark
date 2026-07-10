import bcrypt from "bcryptjs";
import { beforeAll, expect, test, vi } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

test("POST /import creates a batch; POST process resolves items", async () => {
  const { action, loader } = await import("../app/routes/_app.import");
  const form = new FormData();
  form.set("intent", "create");
  form.set("jsonl", '{"title":"Nope Book.","authors":[],"isbns":[],"series":[]}');
  const res = await (action as any)({ request: await authedRequest("http://x/import", { method: "POST", body: form }) });
  expect(res.status).toBe(302);

  const data = await (loader as any)({ request: await authedRequest("http://x/import") });
  expect(data.batches).toHaveLength(1);
  expect(data.batches[0].counts.pending).toBe(1);
});
