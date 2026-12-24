#!/usr/bin/env bash
# Updates the running app: pulls main, then does only what the changes need. It installs packages if they
# changed, backs up the library before a database change, and rebuilds and restarts if the app changed.
#   --force  rebuild and restart even if nothing changed
set -euo pipefail

FORCE='' PULLED=''
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --pulled) PULLED=1 ;;
    *) echo "usage: npm run bounce [-- --force]" >&2; exit 1 ;;
  esac
done

# The main checkout even when run from a worktree, as in install-app-agent.sh.
REPO="$(cd "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)"
cd "$REPO"

if [[ -z "$PULLED" ]]; then
  BRANCH="$(git branch --show-current)"
  [[ "$BRANCH" == main ]] || { echo "$REPO is on ${BRANCH:-no branch}, not main; switch to main, then try again" >&2; exit 1; }
  git pull --quiet --no-rebase --ff-only || { echo "couldn't update from GitHub; the running app is unchanged" >&2; exit 1; }
  # The pull may have changed this script, so go on with the version it brought.
  exec bash scripts/bounce.sh --pulled ${FORCE:+--force}
fi

# The commit last built, then "unsure" if that build failed or included uncommitted changes.
STAMP=build/.bounced
# The package-lock.json last installed. npm ci empties node_modules first, so a failed install leaves none.
LOCK=node_modules/.bounced-lock
# What the running app isn't built from. The install script is the exception, checked by name.
APP=(. ':(exclude)docs' ':(exclude)tests' ':(exclude)e2e' ':(exclude)scripts' ':(exclude).github' ':(exclude)*.md')

LAST='' UNSURE=''
if [[ -f "$STAMP" ]]; then read -r LAST UNSURE < "$STAMP" || true; fi
git cat-file -e "$LAST^{commit}" 2>/dev/null || LAST=
HEAD="$(git rev-parse HEAD)"
changed() { [[ -z "$LAST" ]] || ! git diff --quiet "$LAST" "$HEAD" -- "$@"; }

if [[ -n "$LAST" && "$LAST" != "$HEAD" ]]; then
  echo "New since the last bounce:"
  git log --first-parent -n 10 --format='  %s' "$LAST..$HEAD"
fi
DIRTY="$(git status --porcelain -- "${APP[@]}")"
[[ -z "$DIRTY" ]] || printf 'Including uncommitted changes:\n%s\n' "$DIRTY"

if ! cmp -s package-lock.json "$LOCK"; then
  echo "Installing packages..."
  npm ci
  cp package-lock.json "$LOCK"
fi

WHY=
if [[ -n "$FORCE" ]]; then WHY="as asked"
elif changed "${APP[@]}" || changed scripts/install-app-agent.sh; then WHY="the app changed"
elif [[ -n "$DIRTY" || -n "$UNSURE" ]]; then WHY="the last build may not match the code"
elif [[ .env -nt "$STAMP" ]]; then WHY=".env changed"
elif ! launchctl print "gui/$(id -u)/com.earmark.app" >/dev/null 2>&1; then WHY="the app isn't running"
fi
if [[ -z "$WHY" ]]; then
  echo "The app is already up to date."
  exit 0
fi

DB="$(node --env-file-if-exists=.env -p 'process.env.DATABASE_PATH || "data/app.db"')"
if changed drizzle && [[ -f "$DB" ]]; then
  echo "The database may change, so backing up the library first..."
  npm run backup || { echo "the backup failed, so the running app is unchanged" >&2; exit 1; }
fi

echo "Rebuilding and restarting: $WHY."
[[ -z "$LAST" ]] || echo "$LAST unsure" > "$STAMP"
scripts/install-app-agent.sh
echo "$HEAD${DIRTY:+ unsure}" > "$STAMP"
