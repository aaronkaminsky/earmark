# ISBN Handling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop storing mismatched ISBN pairs, reject mistyped ISBNs, and explain an ISBN duplicate on add-by-hand instead of silently opening the other book.

**Architecture:** `isValidIsbn` in `app/lib/normalize.ts`; pairing rule in `ingestCandidate` (`app/lib/catalog.server.ts`); add-by-hand action/UI in `app/routes/_app.add.tsx`.

**Tech Stack:** React Router 7, drizzle/better-sqlite3, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-isbn-handling-design.md`

## Global Constraints

- Copy, verbatim: `That isn't a valid ISBN — check the digits.` (replaces `That isn't a valid ISBN.`); `That ISBN is already on ` + title + `.`; link `Open that book`; button `Add anyway without the ISBN`.
- Check-digit validation only on add-by-hand; `cleanIsbn` behaviour unchanged.
- `addBookByHand` signature/return unchanged; `findByIsbns` unchanged. No migration.
- Tests: `caffeinate -ims npx vitest run`; `npm run typecheck`; e2e `caffeinate -ims npx playwright test` (specs depend on core-loop.spec.ts running first).

## Review Focus

1. ISBN-10 ending in `X` (e.g. `080442957X`) is valid; lowercase `x` too. (Task 1 test)
2. Candidate with only ISBN-10s still stores the first ISBN-10. (Task 1 test)
3. "Add anyway without the ISBN" keeps title/authors/series/status and creates a new work with no edition. (Task 2 test)
4. Duplicate found via the *other* form (typed 13, stored 10) shows the notice too. (Task 2 test)
5. Existing hand-add tests that use made-up ISBNs must now use valid ones (e.g. `9781632157302` is invalid — use `9781632157300`; `1401240437` and `9781401251376` are valid).

---

### Task 1: isValidIsbn and search-add pairing

**Files:** Modify `app/lib/normalize.ts`, `app/lib/catalog.server.ts` (~line 89-90); tests `tests/normalize.test.ts`, `tests/catalog.test.ts`.

**Produces:** `export function isValidIsbn(isbn: string): boolean` — input is a `cleanIsbn` result (10 or 13 chars, X uppercase only in last place of a 10).

- [ ] **Step 1: Failing tests.** `isValidIsbn`: true for `9781250793799`, `1250793793`, `080442957X`, `9780765334220`; false for `9781250793792`, `1250793794`, `X804429570`, `12345`. `ingestCandidate` with `isbns: ["9781250153708", "1250793793"]` stores `isbn13 "9781250153708", isbn10 null`; with `["9781250793799", "1250793793"]` stores both; with `["1250793793"]` stores `isbn13 null, isbn10 "1250793793"`; with `["9781250153708", "1250793793", "1250153700"]` stores isbn10 `1250153700` (the matching one, not the first).
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement. Pairing: `isbn10 = isbn13 ? isbns.find(i => i.length === 10 && i === otherIsbnForm(isbn13)) ?? null : isbns.find(i => i.length === 10) ?? null`.
- [ ] **Step 4:** Focused tests pass; typecheck.
- [ ] **Step 5:** Commit `fix: search adds keep only a matching ISBN-10`.

### Task 2: add-by-hand typo check and duplicate notice

**Files:** Modify `app/routes/_app.add.tsx` (`addByHand`, the hand form); tests `tests/routes.add.test.ts`, `tests/add-by-hand.test.ts` if fixtures need valid ISBNs; e2e only if one asserts the old redirect or copy (rg).

**Consumes:** `isValidIsbn` from Task 1.

- [ ] **Step 1: Failing tests** in `tests/routes.add.test.ts`:
  - `isbn: "9781250793792"` → 400 with `That isn't a valid ISBN — check the digits.`; `isbn: "12345"` → same message (update the existing case).
  - existing work with ISBN-10 `1250793793`, post `isbn: "9781250793799"` → not a redirect; action data `{ duplicate: { workId, title } }`; no new work created.
  - same post plus `withoutIsbn: "1"` → redirect to a new `/works/:id`; that work has the typed title, status entry, and no edition row.
  - render (or markup) shows `That ISBN is already on`, the title, a link `Open that book` to `/works/<id>`, and a submit button `Add anyway without the ISBN` with `name="withoutIsbn" value="1"` inside the hand form.
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement: validate with `isValidIsbn` after `cleanIsbn`; if `withoutIsbn === "1"` pass `isbn: null`; when `addBookByHand` returns `created: false`, return `data({ duplicate: { workId, title } })` (title from `work`). In the UI, keep `<details>` open when `actionData.duplicate` or `error`; show the notice (role="status", neutral colour) at the top of the hand form. Inputs are uncontrolled, so values survive the response — do not add keys that remount them.
- [ ] **Step 4:** Full vitest, typecheck, full e2e.
- [ ] **Step 5:** Commit `fix: add by hand explains an ISBN already in the library`.
