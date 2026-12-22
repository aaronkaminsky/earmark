#!/usr/bin/env bash
# Installs a launchd agent that runs `npm run notify`'s script daily at 09:00.
#   --print      write the plist to stdout and change nothing
#   --uninstall  unload the agent and remove its plist
set -euo pipefail

LABEL=com.earmark.notify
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
LOG="$REPO/data/notify.log"

# caffeinate keeps the Mac awake until the check is over; a run cut short by sleep fails half its lookups.
plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-i</string>
    <string>$NODE</string>
    <string>--env-file-if-exists=.env</string>
    <string>--import</string>
    <string>tsx</string>
    <string>scripts/notify.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>9</integer>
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

mkdir -p "$(dirname "$LOG")" "$(dirname "$PLIST")"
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
echo "installed $LABEL: daily at 09:00, repo $REPO, log $LOG"
echo "run one now with: launchctl kickstart $DOMAIN/$LABEL"
