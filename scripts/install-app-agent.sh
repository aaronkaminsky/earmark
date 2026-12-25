#!/usr/bin/env bash
# Builds the app and installs a launchd agent that serves it from login on, restarting it if it stops.
# After updating the code or changing .env, use bounce.sh, which runs this when needed.
#   --print      write the plist to stdout and change nothing
#   --uninstall  unload the agent and remove its plist
set -euo pipefail

LABEL=com.earmark.app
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
LOG="$REPO/data/app.log"
PORT="${PORT:-3000}"
[[ "$PORT" =~ ^[0-9]+$ ]] || { echo "PORT must be a number" >&2; exit 1; }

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
    <string>node_modules/.bin/react-router-serve</string>
    <string>./build/server/index.js</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PORT</key><string>$PORT</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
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

# A server started by hand would keep the port, and the agent would fail over and over behind it.
if ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "port $PORT is in use; stop the running app (Ctrl+C where npm run app is running), then try again" >&2
  exit 1
fi

(cd "$REPO" && npm run app:build)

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
for _ in $(seq 50); do
  # /health opens the library, which is when a database update runs; the login page never touches it.
  if curl -fs -o /dev/null "http://localhost:$PORT/health"; then
    echo "installed $LABEL: serving http://localhost:$PORT, repo $REPO, log $LOG"
    exit 0
  fi
  sleep 0.2
done
if curl -s -o /dev/null "http://localhost:$PORT/login"; then
  echo "installed $LABEL, but the app can't open the library; see $LOG, and Restoring in README.md if you need a backup" >&2
  exit 1
fi
echo "installed $LABEL, but the app isn't answering on port $PORT; see $LOG" >&2
exit 1
