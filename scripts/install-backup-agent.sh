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
NODE="$(node -p process.execPath)" || { echo "node not found on PATH" >&2; exit 1; }

# BEGIN read_backup_dir
# Prints BACKUP_DIR from an .env file: last assignment wins, optional leading `export `,
# matching quotes taken verbatim, otherwise cut at an inline ` #` comment and trimmed.
read_backup_dir() {
  local file=$1 line val
  [[ -f "$file" ]] || return 0
  line="$(grep -E '^[[:space:]]*(export[[:space:]]+)?BACKUP_DIR=' "$file" | tail -1)" || true
  [[ -n "$line" ]] || return 0
  val="${line#*BACKUP_DIR=}"
  val="${val#"${val%%[![:space:]]*}"}"
  if [[ "$val" =~ ^\"([^\"]*)\" ]]; then
    val="${BASH_REMATCH[1]}"
  elif [[ "$val" =~ ^\'([^\']*)\' ]]; then
    val="${BASH_REMATCH[1]}"
  else
    val="${val%%[[:space:]]#*}"
    val="${val%"${val##*[![:space:]]}"}"
  fi
  printf '%s\n' "$val"
}
# END read_backup_dir

# The log goes beside the snapshots. The launchd job has no shell env, so only .env reaches it.
BACKUP_DIR="$(read_backup_dir "$REPO/.env")"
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
# bootout can return before removal completes; bootstrapping too early fails with I/O error 5.
for _ in $(seq 25); do
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break
  sleep 0.2
done
if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  echo "timed out waiting for $LABEL to unload; try again" >&2
  exit 1
fi
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "installed $LABEL: daily at 03:00, repo $REPO, log $LOG"
echo "run one now with: launchctl kickstart $DOMAIN/$LABEL"
