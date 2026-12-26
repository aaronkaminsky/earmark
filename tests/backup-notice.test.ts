import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { BackupNotice } from "../app/components/BackupNotice";
import type { BackupHealth } from "../app/lib/backup-health";

const render = (health: BackupHealth) => renderToStaticMarkup(createElement(BackupNotice, { health }));
// Midday UTC, so the local calendar day is the same in every US and European time zone.
const AT = "2026-11-03T12:00:00.000Z";

test("a healthy backup renders nothing, while a failed one renders its error and the last good day", () => {
  expect(render({ kind: "ok", lastOkAt: AT })).toBe("");

  const failed = render({ kind: "failed", at: AT, error: "disk full.", lastOkAt: "2026-11-02T12:00:00.000Z" });
  expect(failed).toContain("The last backup (2026-11-03) failed: disk full. The last good backup was 2026-11-02.");
  expect(failed).toContain("See <code>data/backup.log</code>.");
});

test("a stale backup names the threshold and the last good day, or says none was recorded", () => {
  expect(render({ kind: "stale", lastOkAt: AT })).toContain(
    "No good backup recorded in the last 36 hours. The last good backup was 2026-11-03.",
  );
  expect(render({ kind: "stale", lastOkAt: null })).toContain("No good backup has been recorded yet.");
});
