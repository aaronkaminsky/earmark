import { NOTIFY_STALE_HOURS, type BackupHealth } from "../lib/backup-health";

/** The local calendar day, as YYYY-MM-DD. */
const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA");

/** Now's warning when the daily notification run has failed or stopped, so silence never reads as "no new books". */
export function NotifyNotice({ health }: { health: BackupHealth | null }) {
  if (!health || health.kind === "ok") return null;
  const text = health.kind === "failed"
    ? `The last notification run (${day(health.at)}) failed: ${health.error.replace(/\.$/, "")}.`
    : `No successful notification run in the last ${NOTIFY_STALE_HOURS} hours. ${
      health.lastOkAt ? `The last one was ${day(health.lastOkAt)}.` : "None has been recorded yet."}`;
  return (
    <p
      aria-live="polite"
      className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
    >
      {text} See <code>data/notify.log</code>.
    </p>
  );
}
