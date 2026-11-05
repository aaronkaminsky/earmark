import { BACKUP_STALE_HOURS, type BackupHealth } from "../lib/backup-health";

/** The local calendar day, as YYYY-MM-DD. */
const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA");

/** The dashboard's warning when the nightly backup has failed or stopped running. Nothing when healthy. */
export function BackupNotice({ health }: { health: BackupHealth }) {
  if (health.kind === "ok") return null;
  const lastGood = health.lastOkAt ? `The last good backup was ${day(health.lastOkAt)}.` : "No good backup has been recorded yet.";
  // "Recorded" rather than "run": the warning reads the database, so a good snapshot whose record
  // couldn't be written looks the same as a missed night. backup.log tells them apart.
  const text = health.kind === "failed"
    ? `The last backup (${day(health.at)}) failed: ${health.error.replace(/\.$/, "")}. ${lastGood}`
    : `No good backup recorded in the last ${BACKUP_STALE_HOURS} hours. ${lastGood}`;
  return (
    <p
      aria-live="polite"
      className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
    >
      {text} See <code>backup.log</code> in your backup folder.
    </p>
  );
}
