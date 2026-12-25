import { expect, test } from "vitest";
import { ActionError, notFound, throwAsResponse } from "../app/lib/action-error";

const caught = (e: unknown) => { try { throwAsResponse(e); } catch (x) { return x; } };

test("an expected refusal becomes a response with its own status and words", async () => {
  const missing = caught(notFound("work")) as Response;
  expect([missing.status, await missing.text()]).toEqual([404, "work not found"]);
  const refused = caught(new ActionError("this creator still has works")) as Response;
  expect([refused.status, await refused.text()]).toEqual([400, "this creator still has works"]);
});

test("any other failure is thrown on as it is, so it is logged as an error", () => {
  const e = new Error("disk trouble");
  expect(caught(e)).toBe(e);
});
