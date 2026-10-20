#!/usr/bin/env bash
# Installs a launchd agent that runs `npm run backup`'s script daily at 03:00.
#   --print      write the plist to stdout and change nothing
#   --uninstall  unload the agent and remove its plist
set -euo pipefail

LABEL=com.didireadthat.backup
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "removed $LABEL"
  exit 0
fi

# The main checkout even when run from a worktree: --git-common-dir is the main .git directory.
REPO="$(cd "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)"
# launchd has no user PATH, so pin the node that is current now. better-sqlite3's native module
# is built for this node, so re-run this script after switching node versions.
NODE="$(command -v node)" || { echo "node not found on PATH" >&2; exit 1; }

# The log goes beside the snapshots. Read BACKUP_DIR the way the script will: env, then .env.
BACKUP_DIR="${BACKUP_DIR:-}"
if [[ -z "$BACKUP_DIR" && -f "$REPO/.env" ]]; then
  BACKUP_DIR="$(sed -n 's/^BACKUP_DIR=\([^#[:space:]]*\).*/\1/p' "$REPO/.env" | tail -1)"
fi
BACKUP_DIR="${BACKUP_DIR:-data/backups}"
[[ "$BACKUP_DIR" == /* ]] || BACKUP_DIR="$REPO/$BACKUP_DIR"
LOG="$BACKUP_DIR/backup.log"

plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>--env-file-if-exists=.env</string>
    <string>--import</string>
    <string>tsx</string>
    <string>scripts/backup-db.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>3</integer>
    <key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
}

if [[ "${1:-}" == "--print" ]]; then
  plist
  exit 0
fi

mkdir -p "$BACKUP_DIR" "$(dirname "$PLIST")"
plist > "$PLIST"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "installed $LABEL: daily at 03:00, repo $REPO, log $LOG"
echo "run one now with: launchctl kickstart $DOMAIN/$LABEL"
