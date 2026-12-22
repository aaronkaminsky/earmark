# Scan Feedback and Waiting Scans Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Visible feedback while a photo is prepared and scanned, and photo scans left mid-review listed on the Scan and Tidy up pages, with a way to finish a scan.

**Architecture:** Server: `waitingScans` and `finishScan` in `app/lib/scan.server.ts`; a `done` intent on the review route. UI: a shared `WaitingScans` list on `/scan` and `/tidy`; a small `Spinner`; working states on `/scan`.

**Tech Stack:** React Router 7, better-sqlite3 + drizzle, Tailwind, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-scan-feedback-design.md`

## Global Constraints

- Open item statuses: `pending`, `needs_review`, `unresolved`. Added: `resolved`, `auto`, `duplicate`. Set aside: `skipped`. Only `photo` batches count.
- Copy, verbatim: `Preparing photo…`; `Reading the photo and looking up books…`; `This can take up to a minute. You can leave; the result will wait under Scans waiting for review.`; section title `Scans waiting for review`; button `Done with this scan`; review group `Set aside`.
- No migration.
- Tests: `caffeinate -ims npx vitest run`; e2e `caffeinate -ims npx playwright test`; typecheck `npm run typecheck`.

## Review Focus

1. A scan whose items are all added — not waiting. (Task 1 test.)
2. A scan with one added and one no-match item — waiting until Done, then not. (Task 1 test.)
3. Done on a scan with nothing open changes nothing and doesn't error. (Task 1 test.)
4. An SJPL batch with `needs_review` items — never listed. (Task 1 test.)
5. A set-aside item with a candidate can still be added from the review page. (Task 1 test.)

---

### Task 1: Waiting scans and Done (server + review page)

**Files:** Modify `app/lib/scan.server.ts`, `app/routes/_app.scan_.$batchId.tsx`. Test: `tests/scan.test.ts`, `tests/routes.scan-batch.test.ts`.

**Interfaces — produces:**
- `type WaitingScan = { batchId: number; createdAt: string; open: number; titles: string[] }`
- `waitingScans(db: Db): WaitingScan[]` — photo batches with ≥1 open item, newest first (`created_at` desc, then id desc); `titles` = up to 3 titles of open items in item-id order, read from `raw` the way `scanBatch` reads them (fall back like it does on bad JSON).
- `finishScan(db: Db, batchId: number): number` — sets every open item of that photo batch to `skipped` (and `updated_at`), returns how many changed; throws if the batch isn't a photo batch.

- [ ] **Step 1: Failing tests** (`tests/scan.test.ts`): all-added batch absent; one added + one `unresolved` → listed with `open: 1` and that item's title only; four open items → 3 titles; SJPL batch with `needs_review` absent; two waiting photo batches → newer first; `finishScan` turns open items `skipped`, leaves `resolved` alone, returns the count, and the batch drops out of `waitingScans`; `finishScan` on a batch with none open returns 0.
- [ ] **Step 2: Failing route tests** (`tests/routes.scan-batch.test.ts`): POST `intent=done` → items skipped, response ok; the loader groups a `skipped` item under `Set aside` (whatever key the route uses; check the rendered/returned group label); a skipped item with one candidate can be added via the existing `add` intent (becomes `resolved`).
- [ ] **Step 3:** Run; expect failures.
- [ ] **Step 4:** Implement. Review route: `intent === "done"` calls `finishScan`. `groupOf` checks `skipped` first → a new `set_aside` group, last in `GROUP_ORDER`, labelled `Set aside`. The form gets a `Done with this scan` submit (`name="intent" value="done"`), shown only while the batch has open items. Set-aside items with no candidates render without a checkbox.
- [ ] **Step 5:** Full vitest + typecheck green. Commit `feat: Done with this scan; waiting scans query`.

### Task 2: Scans waiting for review on Scan and Tidy up

**Files:** Create `app/components/WaitingScans.tsx`; Modify `app/routes/_app.scan.tsx` (loader + section), `app/routes/_app.tidy.tsx` (loader + section), `app/lib/tidy.server.ts` (`tidyCount`). Test: `tests/routes.scan.test.ts`, `tests/routes.tidy.test.ts`, `tests/tidy.test.ts`, `e2e/scan.spec.ts`.

**Interfaces — consumes:** `waitingScans` (Task 1).

- [ ] **Step 1: Failing tests:** `/scan` loader returns `waiting` from `waitingScans`; `/tidy` loader returns it too; `tidyCount` rises by 1 with one waiting photo scan and is unchanged by a fully added one; render: each entry links to `/scan/<batchId>` and shows its titles; the Scan page shows no section when there are none.
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement. `WaitingScans` renders a list: date (match the app's existing date display), titles joined with ` · `, `+N more` when `open > titles.length`, linking to `/scan/:batchId`. On Tidy up, use the page's `Section` with `count={waiting.length}` (its badge tone already follows count) titled `Scans waiting for review`; on Scan, a section above the form, omitted when empty.
- [ ] **Step 4:** e2e (`e2e/scan.spec.ts`): after a fixture scan, navigate away before reviewing (go to `/tidy`) → `Scans waiting for review` lists it with a link; follow it to the review page; press `Done with this scan` → back on `/tidy` the scan is gone.
- [ ] **Step 5:** Full vitest, typecheck, `e2e/scan.spec.ts` + `e2e/tidy.spec.ts`. Commit `feat: scans waiting for review on Scan and Tidy up`.

### Task 3: Working states on the Scan page

**Files:** Create `app/components/Spinner.tsx`; Modify `app/routes/_app.scan.tsx`. Test: `tests/routes.scan.test.ts` (or a render test alongside it), `e2e/scan.spec.ts`.

- [ ] **Step 1: Failing tests** (render with `renderToStaticMarkup`, as other route render tests do): `Spinner` renders an element with `role="status"` and an accessible label; the scan page in a preparing state shows `Preparing photo…` and a disabled Scan button; in the busy state shows both busy strings verbatim and no longer shows the old note `Reading the shelf — this takes a few seconds. Don't leave the page.` If driving these states needs a small extracted presentational component (e.g. `ScanStatus({ phase: "idle" | "preparing" | "scanning" })`), extract it and test that.
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement: `onPick` sets a `preparing` flag before `resizeToJpeg` and clears it after (success or error); the preview area shows the spinner + `Preparing photo…` while preparing; Scan disabled while preparing. While `busy`, an overlay on the preview with the spinner and the two busy strings; keep the button text `Scanning…`. Respect `prefers-reduced-motion` (`motion-safe:animate-spin`).
- [ ] **Step 4:** e2e: in `e2e/scan.spec.ts`, after submitting a fixture scan, assert `Reading the photo and looking up books…` is visible before the review page loads only if it can be observed reliably (the fixture may be instant); otherwise rely on the render test and say so in the report.
- [ ] **Step 5:** ROADMAP done entry: `- 2026-12-21 — **Scan feedback and waiting scans:** a spinner while a photo is prepared and while it is scanned; photo scans not yet reviewed are listed on Scan and Tidy up ("Scans waiting for review"); "Done with this scan" sets the rest aside. Spec \`docs/superpowers/specs/2026-12-21-scan-feedback-design.md\`.`
- [ ] **Step 6:** Full vitest, typecheck, full e2e. Commit `feat: visible working states while preparing and scanning a photo`.
