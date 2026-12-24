import { expect, test } from "vitest";
import { visibleNotice } from "../app/lib/save-notice";

test("a failed save shows in the toast only once its field is off the screen", () => {
  const failed = { workId: "7", text: "Couldn't save.", failed: { intent: "set_title", title: "X" } };
  expect(visibleNotice({ notice: failed, editor: "7" })).toBeNull();
  expect(visibleNotice({ notice: failed, editor: "8" })).toBe(failed);
  expect(visibleNotice({ notice: failed, editor: null })).toBe(failed);
  const saved = { workId: "7", text: "Title saved" };
  expect(visibleNotice({ notice: saved, editor: "7" })).toBe(saved);
});
