import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

test("the backup agent logs to data/backup.log, wherever the snapshots go", () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "backup-agent-")));
  try {
    execFileSync("git", ["init", "-q", repo]);
    mkdirSync(join(repo, "scripts"));
    copyFileSync("scripts/install-backup-agent.sh", join(repo, "scripts/install-backup-agent.sh"));
    writeFileSync(join(repo, ".env"), "BACKUP_DIR=/synced/backups\n");

    const plist = execFileSync("bash", [join(repo, "scripts/install-backup-agent.sh"), "--print"], { encoding: "utf8" });

    const log = `<string>${repo}/data/backup.log</string>`;
    expect(plist).toContain(`<key>StandardOutPath</key>${log}`);
    expect(plist).toContain(`<key>StandardErrorPath</key>${log}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
