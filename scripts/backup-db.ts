import { runNightlyBackup } from "../app/lib/backup.server";
import { backupDir, backupRetention, databasePath } from "../app/lib/config.server";

// One line per run either way: this is what lands in the launchd agent's backup.log. The run is
// also recorded in the database, which is what the dashboard's backup warning reads.
const { ok, recorded, line } = await runNightlyBackup({ dbPath: databasePath(), destDir: backupDir(), retention: backupRetention(), now: new Date() });
if (ok && recorded) {
  console.log(line);
} else {
  // A good snapshot that couldn't be recorded still exits non-zero: the dashboard will soon warn
  // that no backup was recorded, and this line is where to look for why.
  console.error(line);
  process.exitCode = 1;
}
