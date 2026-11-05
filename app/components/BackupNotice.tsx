import { BACKUP_STALE_HOURS, type BackupHealth } from "../lib/backup-health";

const day = (iso: string) => iso.slice(0, 10);

/** The dashboard's warning when the nightly backup has failed or stopped running. Nothing when healthy. */
export function BackupNotice({ health }: { health: BackupHealth }) {
  if (health.kind === "ok") return null;
  const lastGood = health.lastOkAt ? `The last good backup was ${day(health.lastOkAt)}.` : "No good backup has been recorded yet.";
  const text = health.kind === "failed"
    ? `The last backup (${day(health.at)}) failed: ${health.error.replace(/\.$/, "")}. ${lastGood}`
    : `No backup in the last ${BACKUP_STALE_HOURS} hours. ${lastGood} The nightly backup may have stopped.`;
  return (
    <p
      aria-live="polite"
      className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
    >
      {text} See <code>backup.log</code> in your backup folder.
    </p>
  );
}
