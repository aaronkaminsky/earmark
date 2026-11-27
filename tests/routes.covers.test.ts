import bcrypt from "bcryptjs";
import { beforeAll, expect, test } from "vitest";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
});

async function authedRequest(url: string) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  return new Request(url, { headers: { Cookie: (await createSessionCookie("pw"))! } });
}

let n = 0;
async function uploadedWork(bytes: Buffer) {
  const { getDb } = await import("../app/db/client.server");
  const { ingestCandidate } = await import("../app/lib/catalog.server");
  const { setUploadCover } = await import("../app/lib/covers.server");
  const db = getDb();
  const { workId } = ingestCandidate(db, { provider: "t", externalId: `CR${++n}`, title: `Cover Route ${n}`, authors: [], isbns: [] });
  if (bytes.length) setUploadCover(db, workId, bytes, "image/jpeg", 1);
  return workId;
}

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

test("serves the bytes with the type and cache header", async () => {
  const id = await uploadedWork(jpeg);
  const { loader } = await import("../app/routes/covers.$workId");
  const res: any = await (loader as any)({ request: await authedRequest(`http://x/covers/${id}?v=1`), params: { workId: String(id) } });
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("image/jpeg");
  expect(res.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
  expect(Buffer.from(await res.arrayBuffer())).toEqual(jpeg);
});

test("the cover route needs a session", async () => {
  const id = await uploadedWork(jpeg);
  const { loader } = await import("../app/routes/covers.$workId");
  const thrown = await (loader as any)({ request: new Request(`http://x/covers/${id}`), params: { workId: String(id) } })
    .then(() => null, (e: unknown) => e);
  expect(thrown).toBeInstanceOf(Response);
  expect((thrown as Response).status).not.toBe(200);
});

test("404 without an upload", async () => {
  const id = await uploadedWork(Buffer.alloc(0));
  const { loader } = await import("../app/routes/covers.$workId");
  const thrown = await (loader as any)({ request: await authedRequest(`http://x/covers/${id}`), params: { workId: String(id) } })
    .then(() => null, (e: unknown) => e);
  expect((thrown as Response).status).toBe(404);
});
