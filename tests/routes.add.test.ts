import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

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

test("action ingests candidate and redirects to work page", async () => {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const { action } = await import("../app/routes/_app.add");
  const cookie = (await createSessionCookie("pw"))!;
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "want_to_read");
  form.set("candidate", JSON.stringify({
    provider: "manual-test", externalId: "M1", title: "Ancillary Justice",
    authors: ["Ann Leckie"], isbns: ["9780316246620"],
  }));
  const res = await (action as any)({
    request: new Request("http://x/add", { method: "POST", body: form, headers: { Cookie: cookie } }),
  });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toMatch(/^\/works\/\d+$/);
});

test("action rejects malformed candidate JSON with 400", async () => {
  const { action } = await import("../app/routes/_app.add");
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "want_to_read");
  form.set("candidate", "{not json");
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/add", { method: "POST", body: form }) });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("action rejects a candidate missing required fields with 400", async () => {
  const { action } = await import("../app/routes/_app.add");
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "want_to_read");
  form.set("candidate", JSON.stringify({ provider: "manual-test", title: "No External Id" }));
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/add", { method: "POST", body: form }) });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});

test("action rejects an invalid status with 400", async () => {
  const { action } = await import("../app/routes/_app.add");
  const form = new FormData();
  form.set("intent", "add");
  form.set("status", "not_a_status");
  form.set("candidate", JSON.stringify({
    provider: "manual-test", externalId: "M2", title: "Some Book",
    authors: ["An Author"], isbns: [],
  }));
  let caught: any;
  try {
    await (action as any)({ request: await authedRequest("http://x/add", { method: "POST", body: form }) });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Response);
  expect(caught.status).toBe(400);
});
