import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { jobRun } from "../db/schema";
import type { BackupHealth } from "./backup-health";

/** Whether a scheduled job is still running, read from the job_run rows it leaves. */
export function jobHealth(db: Db, type: "backup" | "notify", staleHours: number, now: Date = new Date()): BackupHealth {
  const isType = eq(jobRun.type, type);
  const [latest] = db.select().from(jobRun).where(isType).orderBy(desc(jobRun.startedAt)).limit(1).all();
  const [lastOk] = db.select().from(jobRun).where(and(isType, eq(jobRun.status, "done")))
    .orderBy(desc(jobRun.startedAt)).limit(1).all();
  const lastOkAt = lastOk?.startedAt ?? null;
  if (latest?.status === "failed") {
    let error = latest.summary ?? "unknown error";
    try {
      const parsed = JSON.parse(error) as { error?: unknown };
      if (typeof parsed.error === "string") error = parsed.error;
    } catch {
      // Not JSON: show the stored text as it is.
    }
    return { kind: "failed", at: latest.startedAt, error, lastOkAt };
  }
  if (!lastOkAt || now.getTime() - new Date(lastOkAt).getTime() > staleHours * 3_600_000) {
    return { kind: "stale", lastOkAt };
  }
  return { kind: "ok", lastOkAt };
}
