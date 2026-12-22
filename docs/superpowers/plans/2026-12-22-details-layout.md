# Details Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tidy the work page Details form so the collection note and its reset sit directly under the checkbox they belong to.

**Architecture:** Markup-only change in `app/routes/_app.works.$id.tsx`'s Details `EditSection`; the reset button moves into the note and targets a separate form via the `form` attribute.

**Tech Stack:** React Router 7, Tailwind, vitest (`renderToStaticMarkup`), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-details-layout-design.md`

## Global Constraints

- Copy, verbatim: `Hardcover says so.`; `You set this. Hardcover says it is one`; `You set this. Hardcover says it isn't one`; separator ` · `; reset `Use Hardcover's answer`; labels `Unpublished`, `Collection of stories`.
- When the note shows: unset + Hardcover yes → `Hardcover says so.`; set and differs → the "You set this" sentence + reset; otherwise none.
- Reset posts `intent=reset_collection` alone (never submits Details fields); no nested `<form>`.
- No data/behaviour changes; `collectionWas` and `edit_work` logic untouched.
- Tests: `caffeinate -ims npx vitest run`; e2e `caffeinate -ims npx playwright test` (work-page specs depend on core-loop running first); `npm run typecheck`.

## Review Focus

1. Answer 0 while Hardcover yes → "it is one" sentence + reset. (test)
2. Answer 1 while Hardcover no → "it isn't one" sentence + reset. (test)
3. Pressing the reset doesn't save edits typed into Title (separate form). (e2e or markup assertion that the reset button's `form` attribute points at a form that contains only the reset intent)
4. Markup has no `<form>` nested inside another. (test)
5. Phone width: each checkbox and its note stay together (stacked block). (visual, reviewer reads classes)

---

### Task 1: Details layout and note copy

**Files:** Modify `app/routes/_app.works.$id.tsx` (Details `EditSection`), `tests/work-page-render.test.ts` (and any e2e asserting the old `(Hardcover says so)` copy or the reset's position — rg for it).

- [ ] **Step 1: Failing tests** in `tests/work-page-render.test.ts`, updating the existing collection render cases:
  - NULL answer, Hardcover yes → contains `Hardcover says so.`; no `Use Hardcover&#x27;s answer` (match React's escaping, or assert via a regex on `Use Hardcover`), no `(Hardcover says so)`.
  - answer 0, Hardcover yes → contains `You set this. Hardcover says it is one` and the reset.
  - answer 1, Hardcover no → contains `You set this. Hardcover says it isn&#x27;t one` (escaped) and the reset.
  - equal answers (1/yes, 0/no) and NULL/no → no note, no reset.
  - the reset `<button>` has a `form="<id>"` attribute and a `<form id="<id>">` exists containing `name="intent" value="reset_collection"` and no other named inputs; the markup contains no `<form` between a `<form` and its `</form>` (no nesting).
  - the note appears after `Collection of stories` and before the `Save` button in the markup.
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement the layout per the spec: text fields row; a stacked block with each checkbox (and the collection note under it, indented to the label text); Save last. The reset is `<button type="submit" form="reset-collection">` styled as a small link (match existing link styles on the page, e.g. underline + hover orange), inside the note; the `<Form id="reset-collection" method="post">` with only the hidden intent sits outside the Details form (e.g. right after it) and renders only when the reset shows.
- [ ] **Step 4:** Full vitest, typecheck, full e2e.
- [ ] **Step 5:** Commit `fix: collection note and reset sit under their checkbox`.
