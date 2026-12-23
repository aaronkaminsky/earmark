import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { NotifyNotice } from "../app/components/NotifyNotice";
import { createTestDb } from "../app/db/client.server";
import { jobRun } from "../app/db/schema";
import { NOTIFY_STALE_HOURS, type BackupHealth } from "../app/lib/backup-health";
import { jobHealth } from "../app/lib/job-health.server";

const render = (health: BackupHealth | null) => renderToStaticMarkup(createElement(NotifyNotice, { health }));
const AT = "2026-11-03T12:00:00.000Z";

test("nothing shows when notifications are off or healthy", () => {
  expect(render(null)).toBe("");
  expect(render({ kind: "ok", lastOkAt: AT })).toBe("");
});

test("a failed run shows its day, its error and where to look", () => {
  const html = render({ kind: "failed", at: AT, error: "ntfy answered 429", lastOkAt: null });
  expect(html).toContain("The last notification run (2026-11-03) failed: ntfy answered 429.");
  expect(html).toContain("data/notify.log");
});

test("a missing run names the threshold and the last good day, or says there was none", () => {
  expect(render({ kind: "stale", lastOkAt: AT })).toContain(
    "No successful notification run in the last 48 hours. The last one was 2026-11-03.");
  expect(render({ kind: "stale", lastOkAt: null })).toContain(
    "No successful notification run in the last 48 hours. None has been recorded yet.");
});

test("notification health ignores backups and goes stale after 48 hours", () => {
  const now = new Date("2026-11-05T12:00:00.000Z");
  const health = (rows: { type: string; hours: number }[]) => {
    const db = createTestDb();
    for (const r of rows) {
      const at = new Date(now.getTime() - r.hours * 3_600_000).toISOString();
      db.insert(jobRun).values({ type: r.type, status: "done", startedAt: at, finishedAt: at }).run();
    }
    return jobHealth(db, "notify", NOTIFY_STALE_HOURS, now).kind;
  };
  expect(health([{ type: "backup", hours: 1 }])).toBe("stale");
  expect(health([{ type: "notify", hours: 47 }])).toBe("ok");
  expect(health([{ type: "notify", hours: 49 }])).toBe("stale");
});
