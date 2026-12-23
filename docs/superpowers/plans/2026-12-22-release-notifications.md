# Release Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A daily script that checks for new releases and sends a weekly summary and release-day alerts to a phone through ntfy.

**Architecture:** Release dates become stored data on `work`, filled by the existing check, the add paths and the book page. A daily launchd job runs `scripts/notify.ts`, a thin wrapper over `app/lib/notify.server.ts`, which decides what to send from database state and sends through `app/lib/ntfy.server.ts`. Every run leaves a `job_run` row of type `notify`, which the Now page reads for its warning.

**Tech Stack:** TypeScript, better-sqlite3 + drizzle, React Router 8, Vitest, Playwright, launchd, ntfy's JSON publish API. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-22-release-notifications-design.md`

## Global Constraints

- `NTFY_TOPIC` and `NTFY_TOKEN` never appear in logs, `job_run`, or errors.
- No test contacts ntfy or any provider; clock and `fetch` are injected.
- Release dates are `YYYY-MM-DD`. Hardcover's January 1 is a placeholder and is never stored; a typed one is.
- "Today" and "Sunday" in notifications are local time. `checkUnpublished` keeps its UTC "today".
- Alerts reach back 14 days. Summaries list at most 10 books. The job counts as stale after 48 hours.
- Label `com.earmark.notify`, daily 09:00, log `data/notify.log`.
- Bound parameters only in SQL. No attribution lines in commits.

## Review Focus

1. The Mac wakes with no network: the run waits, then fails without marking anything as sent (Task 4, Task 5).
2. A book was read, abandoned or removed before its release day: no alert (Task 5).
3. Titles with accents, emoji or quotes arrive intact, so they go in a JSON body, not headers (Task 4).
4. ntfy answers 429 or 5xx, or times out: the run is `failed`, the topic stays out of the error, and the next run retries (Tasks 4, 5).
5. An impossible typed date (2027-02-31) is refused, not stored (Task 3).

## Files

| File | Responsibility |
|---|---|
| `drizzle/0024_release_date.sql`, `drizzle/meta/_journal.json`, `app/db/schema.ts` | two columns |
| `app/lib/release-date.ts` (new) | pure date parsing and formatting, safe for components |
| `app/lib/unpublished.server.ts` | storing dates, publishing on them |
| `app/lib/releases.server.ts`, `series-compare.server.ts`, `catalog.server.ts` | feeding dates in; threshold option; merge |
| `app/routes/_app.works.$id.tsx`, `app/routes/_app.tidy.tsx`, `app/lib/tidy.server.ts` | typing and showing dates |
| `app/lib/ntfy.server.ts` (new), `app/lib/config.server.ts` | sending |
| `app/lib/notify.server.ts` (new) | what to send, the daily run |
| `app/lib/job-health.server.ts` (new), `app/components/NotifyNotice.tsx` (new), `app/routes/_app._index.tsx` | the warning |
| `scripts/notify.ts`, `scripts/install-notify-agent.sh` (new), `package.json` | running it |

---

### Task 1: Release dates stored and used by the Unpublished check

**Files:** migration and schema above; create `app/lib/release-date.ts`; modify `app/lib/unpublished.server.ts`. Test: `tests/release-date.test.ts` (new), `tests/unpublished.test.ts`.

**Interfaces — Produces:**
- `work.releaseDate`, `work.releaseAlertedAt` (`release_date`, `release_alerted_at`, nullable text)
- `parseReleaseDate(raw: string | null | undefined): string | null` — a real calendar date, else null
- `providerReleaseDate(raw: string | null | undefined): string | null` — the same, but null for `-01-01`
- `formatReleaseDate(d: string): string` — `"May 4, 2027"`, formatted in UTC
- `noteFutureRelease(db: Db, workId: number, raw: string | null | undefined, now?: Date): boolean` in `unpublished.server.ts`

- [ ] **Step 1: Write failing tests**

```ts
// release-date.test.ts
expect(parseReleaseDate("2027-05-04")).toBe("2027-05-04");
for (const bad of ["2027-02-31", "2027", "", null, undefined]) expect(parseReleaseDate(bad)).toBeNull();
expect(parseReleaseDate("2030-01-01")).toBe("2030-01-01");
expect(providerReleaseDate("2030-01-01")).toBeNull();
expect(providerReleaseDate("2030-01-02")).toBe("2030-01-02");
expect(formatReleaseDate("2027-05-04")).toBe("May 4, 2027");
```

In `unpublished.test.ts` (its `now` is 2026-12-17), one test each:

| Case | Expect |
|---|---|
| Hardcover says 2027-03-02 | stored `releaseDate` 2027-03-02, still Unpublished |
| Hardcover says 2026-01-01, book Unpublished with year 2026 | still Unpublished, `releaseDate` null |
| no Hardcover link, stored 2026-12-17 | published, noticed, `releaseDate` kept |
| no Hardcover link, stored 2026-12-18 | still Unpublished |
| stored 2027-06-01; Hardcover says year 2028 only | date and year 2027 unchanged |
| stored 2026-12-10; Hardcover says 2027-02-02 | date replaced, still Unpublished |
| `noteFutureRelease` with 2026-12-29 on a want-to-read book, not flagged | true; flagged, year 2026, date stored, notice and `releaseAlertedAt` cleared |
| `noteFutureRelease` with 2026-12-29 on a `read` book; with 2026-12-01; with 2027-01-01 | false; row unchanged |

- [ ] **Step 2:** `npx vitest run tests/release-date.test.ts tests/unpublished.test.ts` — new tests fail.
- [ ] **Step 3: Implement.** Hand-write the migration as two `ALTER TABLE ... ADD` statements separated by `--> statement-breakpoint`, as in 0020; journal entry idx 24, `when` 1798051760699. In `checkUnpublished`, the effective date is `providerReleaseDate(hc?.releaseDate) ?? stored`; when there is one, it alone decides year and publication. Store a Hardcover date whenever it differs. The opening bulk UPDATE also clears `release_alerted_at`.
- [ ] **Step 4:** Same command passes, then `npm test`. Existing tests that publish on a January 1 date, if any, change only if they contradict the spec.
- [ ] **Step 5:** Commit `feat: store release dates and publish books on them`.

### Task 2: Dates arrive from Hardcover without typing

**Files:** Modify `app/lib/releases.server.ts` (`checkViaSeriesSource`, `addReleaseToLibrary`), `app/lib/series-compare.server.ts` (`addMemberNow`), `app/lib/catalog.server.ts` (`mergeWorks`). Test: `tests/releases-hardcover.test.ts`, `tests/series-compare-actions.test.ts`, `tests/catalog.test.ts`.

**Interfaces — Consumes:** `noteFutureRelease`.

- [ ] **Step 1: Write failing tests.** Use dates relative to the real clock (30 days ahead, shifted a day if that is January 1), since these paths take no `now`.
  - Adding a release dated 30 days ahead as `want_to_read` leaves the work Unpublished with that date; adding it as `read` leaves both alone.
  - Adding a missing series book with a future `releaseDate` does the same.
  - A routine check of a matched series copies a future date onto a linked want-to-read book already in the library, and leaves a linked `read` book alone.
  - `mergeWorks`: kept book Unpublished with no date takes the other's; one with its own date keeps it; a published one stays null.
- [ ] **Step 2:** Run those files; the new tests fail.
- [ ] **Step 3: Implement.** Call `noteFutureRelease` after the library entry is written in both add paths, inside the existing transaction where there is one. In the member loop, do it before the `linkedBooks` `continue`, looking up the work through `external_id`.
- [ ] **Step 4:** Those files pass, then `npm test`.
- [ ] **Step 5:** Commit `feat: copy release dates from Hardcover onto want-to-read books`.

### Task 3: Release date on the book page and Tidy

**Files:** Modify `app/routes/_app.works.$id.tsx`, `app/lib/tidy.server.ts` (`waiting` gains `releaseDate: string | null`), `app/routes/_app.tidy.tsx`. Test: `tests/routes.works.test.ts`, `tests/tidy.test.ts`, `e2e/work-page.spec.ts`.

**Interfaces — Consumes:** `parseReleaseDate`, `formatReleaseDate`. Form field name: `releaseDate`.

- [ ] **Step 1: Write failing tests** for the `edit_work` action:
  - a date a year ahead, year field blank: date stored, year from the date, Unpublished set, notice and `releaseAlertedAt` cleared;
  - `releaseDate=2027-02-31` returns 400 and stores nothing;
  - an empty `releaseDate` clears the stored date;
  - a form without the field leaves the stored date alone;
  - a typed January 1 is stored.

  Tidy: a waiting book with a date returns it. E2E: on a book's Details, ticking Unpublished reveals "Release date"; saving a date a year ahead shows "Unpublished · expected <formatted date>".
- [ ] **Step 2:** `npx vitest run tests/routes.works.test.ts tests/tidy.test.ts` — new tests fail.
- [ ] **Step 3: Implement.** A labelled `<Input type="date" name="releaseDate">` beside First published, revealed by CSS (`has-[...]:`) when the Unpublished box is ticked or a date is set, so it needs no JavaScript. `YearLabel` takes `releaseDate` and prefers it. Tidy's waiting rows show the date in place of the year.
- [ ] **Step 4:** Unit files pass; `npm run typecheck`; `caffeinate -ims npx playwright test e2e/work-page.spec.ts e2e/tidy.spec.ts`.
- [ ] **Step 5:** Commit `feat: edit and show a book's release date`.

### Task 4: Sending through ntfy

**Files:** Create `app/lib/ntfy.server.ts`; modify `app/lib/config.server.ts`, `.env.example`. Test: `tests/ntfy.test.ts` (new), `tests/config.test.ts`.

**Interfaces — Produces:**
```ts
export type NtfyConfig = { server: string; topic: string; token?: string };
export type Push = { title: string; message: string };
export function ntfyConfig(): NtfyConfig | null;           // config.server.ts; null without NTFY_TOPIC
export async function sendPush(c: NtfyConfig, p: Push, fetchFn?: typeof fetch): Promise<void>;
export async function waitForServer(c: NtfyConfig, o?: { timeoutMs?: number; intervalMs?: number; fetchFn?: typeof fetch }): Promise<boolean>;
```

- [ ] **Step 1: Write failing tests**
  - `ntfyConfig`: null when unset or blank; default server `https://ntfy.sh`; trims values and drops a trailing slash.
  - `sendPush` POSTs to the server root (not `/topic`), JSON body equal to `{ topic, title, message }`, with title `Émile’s "Été" 🎉` round-tripping; `Authorization: Bearer <token>` only with a token.
  - A 429 rejects with `ntfy answered 429`; a thrown fetch error rejects with `ntfy could not be reached`. In both, `String(error)` excludes the topic and token even when the response body and the original error contain them.
  - `waitForServer` returns true after two failed attempts then any HTTP response; returns false once `timeoutMs` passes.
- [ ] **Step 2:** Run both files; new tests fail.
- [ ] **Step 3: Implement.** 10-second timeout per send. Do not attach the original error as `cause`. `waitForServer` defaults: 5 minutes, every 10 seconds, `HEAD` on the server root. Document the three variables in `.env.example`.
- [ ] **Step 4:** Both files pass.
- [ ] **Step 5:** Commit `feat: send push messages through ntfy`.

### Task 5: Deciding what to send, and the daily run

**Files:** Create `app/lib/notify.server.ts`; modify `app/lib/releases.server.ts` (export `isReleaseCheckRunning` and `ENGLISH_OR_UNKNOWN`; add `staleAfterMs?: number` to `runReleaseCheck`'s options; add `hasStaleFollows(db: Db, staleAfterMs?: number): boolean`, used by `isReleaseCheckStale`). Test: `tests/notify.test.ts` (new), `tests/release-check-progress.test.ts`.

**Interfaces — Produces:**
```ts
export type WeeklyMark = { at: string; lastReleaseId: number };
export function lastWeeklyMark(db: Db): WeeklyMark | null;        // newest notify row that has one, whatever its status
export function weeklyDue(mark: WeeklyMark | null, now: Date): boolean;
export function weeklySummary(db: Db, mark: WeeklyMark | null, now: Date): Push | null;
export function dueAlerts(db: Db, now: Date): { workId: number; push: Push }[];
export async function runNotify(o: {
  db: Db; providers: MetadataProvider[]; seriesSource: SeriesSource | null;
  config: NtfyConfig | null; now: Date;
  send?: typeof sendPush; wait?: typeof waitForServer;
}): Promise<{ ok: boolean; line: string }>;                        // never throws
```
`job_run.summary` JSON: `{ checked, found, alerts, weekly: WeeklyMark | null, error?: string }`.

- [ ] **Step 1: Write failing tests for the decisions**
  - `weeklyDue`: null → true. Marked Sunday 09:00, asked Saturday → false; the next Sunday 09:00 → true; marked the previous Sunday, asked Monday → true; marked that Monday, asked Tuesday → false. Build dates with the local constructor `new Date(2027, 0, 3, 9)`.
  - `weeklySummary`: seed one English sweep find alongside one each of French, `backlist`, `dismissed`, and id ≤ `lastReleaseId`. Title is `1 new book in what you follow`; the message names only that book, as `<title> · <followed name> (2027)`. A full date shows as `(May 4, 2027)`, an unknown one shows no brackets.
  - The same `match_key` under two follows is one line and counts once.
  - 12 finds → title says 12, ten lines, then `and 2 more in Releases`.
  - No finds → null.
  - Expected-this-year line: with a want-to-read Unpublished book for this year and no date, a null mark or one from last year adds `Expected in 2027, no release date yet: <title>`; a mark from this year does not. With no finds the title is `Books expected this year`.
  - `dueAlerts`: released today → `Out today`; yesterday → `Out now`; message `<title> · <author>`. Released 14 days ago → included; 15 → not. Excluded, each seeded beside one that qualifies: status `read`, no library entry, still Unpublished, notice null, already alerted.
- [ ] **Step 2: Write failing tests for the run**
  - A failed alert send: `ok` false, `release_alerted_at` null, row `failed`; the next run sends it, and a third sends nothing.
  - A failed weekly send stores `weekly: null` and is retried next day; success is not repeated.
  - One alert failing doesn't stop another alert or the summary.
  - Nothing to say on a due day: no send, mark recorded.
  - A book published by an earlier `checkUnpublished` call still alerts.
  - `wait` returning false: nothing sent or marked, no provider called, row `failed` with `No network`.
  - Fresh follows on a non-summary day: no `release_check` row is added, and the Unpublished check still ran.
  - A follow checked 2 days ago is checked on a summary day and not on another day.
  - A `release_check` already running: none started, messages still sent.
  - `runReleaseCheck` throwing: messages still sent, `ok` false.
  - `config` null: checks run, nothing sent, no mark, no alert stamped, `ok` true.
  - The line and stored summary exclude the topic when `send` rejects.
- [ ] **Step 3:** `npx vitest run tests/notify.test.ts` — fails.
- [ ] **Step 4: Implement.** Order as in the spec; decide `weeklyDue` once, at the start. `lastReleaseId` is `max(release.id)` read when the summary is built. With a config, wait on the ntfy server first; without one, skip waiting. Stamp each alert right after its send. Insert the `job_run` row only at the end, as backups do, so a crash shows up as staleness. Cut titles at 80 characters to stay under ntfy's 4,096-byte message limit. Line format: `<iso> notify ok checked=… found=… alerts=… weekly=sent|empty|no` or `<iso> notify FAILED <error>`.
- [ ] **Step 5:** `npx vitest run tests/notify.test.ts tests/release-check-progress.test.ts`, then `npm test`.
- [ ] **Step 6:** Commit `feat: daily release check with weekly summary and release-day alerts`.

### Task 6: Warning on Now when notifications break

**Files:** Create `app/lib/job-health.server.ts`, `app/components/NotifyNotice.tsx`; modify `app/lib/backup.server.ts`, `app/routes/_app._index.tsx`. Test: `tests/notify-notice.test.ts` (new); `tests/backup-health.test.ts` must pass unchanged.

**Interfaces — Produces:**
- `jobHealth(db: Db, type: "backup" | "notify", staleHours: number, now?: Date): BackupHealth` — the body of today's `backupHealth`, which now delegates to it
- `NOTIFY_STALE_HOURS = 48`, `NotifyNotice({ health }: { health: BackupHealth | null })`
- Now's loader returns `notify: BackupHealth | null`, null without `NTFY_TOPIC`

- [ ] **Step 1: Write failing tests**
  - null and `ok` render nothing.
  - Failed: `The last notification run (2026-11-03) failed: ntfy answered 429.` and names `data/notify.log`.
  - Stale: `No successful notification run in the last 48 hours.`; never run adds `None has been recorded yet.`
  - `jobHealth` for `notify` ignores `backup` rows; 47 hours is ok, 49 is stale.
- [ ] **Step 2:** Run it; it fails.
- [ ] **Step 3: Implement**, styled as `BackupNotice` and placed after it.
- [ ] **Step 4:** `npx vitest run tests/notify-notice.test.ts tests/backup-health.test.ts tests/backup-notice.test.ts tests/routes.now.test.ts` and `npm run typecheck`.
- [ ] **Step 5:** Commit `feat: warn on Now when notifications stop`.

### Task 7: Script, schedule and docs

**Files:** Create `scripts/notify.ts`, `scripts/install-notify-agent.sh`; modify `package.json` (`"notify"`, same form as `"backup"`), `README.md`, `ROADMAP.md`.

- [ ] **Step 1: `scripts/notify.ts`.** `--test` sends one message (`Earmark` / `Notifications are working.`) without opening the database, and exits 1 with a clear message when `NTFY_TOPIC` is unset. Otherwise call `runNotify`, print the line (stderr when not ok) and set `process.exitCode`.
- [ ] **Step 2: Installer.** Follow `install-backup-agent.sh`, including main-checkout resolution, `--print`, `--uninstall` and the bootout wait. Differences: the label, 09:00, the log path, and `ProgramArguments` starting `/usr/bin/caffeinate`, `-i`, then node. No `BACKUP_DIR` parsing.
- [ ] **Step 3: Verify without installing or sending**

```bash
shellcheck scripts/install-notify-agent.sh
bash scripts/install-notify-agent.sh --print | plutil -lint -
env -u NTFY_TOPIC node --import tsx scripts/notify.ts --test; echo "exit $?"
FIXTURE_PROVIDERS=1 DATABASE_PATH="$(mktemp -d)/n.db" node --import tsx scripts/notify.ts
```
Expected: no shellcheck findings; `OK`; an "NTFY_TOPIC is not set" message with `exit 1`; one `notify ok` line.

- [ ] **Step 4: Docs.** README: a Notifications section (install the ntfy app, make a topic with `openssl rand -hex 16`, subscribe, `npm run notify -- --test`, run the installer; titles pass through ntfy; not available under Docker yet) and three rows in the settings table. ROADMAP: remove "Phase 3: background checks and notifications" from open, add a done entry linking the spec.
- [ ] **Step 5: Full check.** `npm test`, `npm run typecheck`, `npm run build`, `caffeinate -ims npm run e2e`.
- [ ] **Step 6:** Commit `feat: schedule release notifications on macOS`.

After merge, the user sets `NTFY_TOPIC` in `.env`, sends a test, and runs the installer. The first run applies migration 0024 if the app hasn't, so take a backup first.
