import { backupDatabase } from "../app/lib/backup.server";
import { backupDir, backupRetention, databasePath } from "../app/lib/config.server";

// One line per run either way: this is what lands in the launchd agent's backup.log.
const started = new Date();
try {
  const r = await backupDatabase({ dbPath: databasePath(), destDir: backupDir(), retention: backupRetention(), now: started });
  console.log(
    `${started.toISOString()} backup ok ${r.path} work=${r.counts.work} library_entry=${r.counts.library_entry} pruned=${r.pruned.length}`,
  );
} catch (error) {
  console.error(`${started.toISOString()} backup FAILED ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
