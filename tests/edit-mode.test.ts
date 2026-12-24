import { expect, test } from "vitest";
import { editMode } from "../app/lib/edit-mode.server";

const ask = (query: string, cookie = "") => editMode(new Request(`http://x/works/1${query}`, { headers: { Cookie: cookie } }));

test("Edit is off until asked for, stays on through its cookie, and ends with Done", async () => {
  expect(await ask("")).toEqual({ editing: false, done: false, setCookie: null });
  const on = await ask("?edit=1");
  expect(on.editing).toBe(true);
  expect(on.setCookie).toMatch(/Max-Age=1800; Path=\/works; HttpOnly; SameSite=Lax/);
  const cookie = on.setCookie!.split(";")[0];
  // Each page opened renews the half hour.
  expect(await ask("", `other=1; ${cookie}`)).toEqual({ editing: true, done: false, setCookie: on.setCookie });
  const off = await ask("?edit=0", cookie);
  expect([off.editing, off.done]).toEqual([false, true]);
  expect(off.setCookie).toContain("Max-Age=0");
  expect((await ask("", off.setCookie!.split(";")[0])).editing).toBe(false);
});
