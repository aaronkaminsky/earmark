# Same Number Twice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tidy lists series with two books at one number (same kind group), with Ignore.

**Architecture:** `listDataGaps` gains `sameNumber`; gap kind `same_number` in `GAP_KINDS` and the `gap_ignore` enum (text column, no migration); the Tidy page renders a GapList; `tidyCount` and the Data gaps count include it.

**Tech Stack:** React Router 8, Drizzle/better-sqlite3, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-20-same-number-twice-design.md`

## Global Constraints

- List title exactly "Same number twice". Kind NULL counts as main. Any series.
- Ignore covers the books of the clash at the time; a new book at that number brings it back.

## Review Focus

- Same number, different kinds (main and side story): not listed.
- NULL kind and 'main' at one number: listed.
- Ignored clash plus a third book at the same number: listed again.
- Two series sharing a book at different numbers: not listed.
- A clash at a decimal number (11.5): listed with "#11.5".

---

### Task 1: The check, Ignore and the Tidy list

**Files:** `app/lib/tidy.server.ts`, `app/db/schema.ts` (gap_ignore kind enum), `app/routes/_app.tidy.tsx`, `tests/tidy.test.ts`, `tests/routes.tidy.test.ts`

**Interfaces:** `DataGaps.sameNumber: { seriesId: number; seriesName: string; position: number; books: { workId: number; title: string }[] }[]`; `ignoreSameNumber(db, seriesId: number, workIds: number[]): void`; action intent `ignore_same_number` (seriesId, workIds as repeated `workId`).

- [ ] Failing tests in `tests/tidy.test.ts` for each Review Focus line, plus "ignoring a clash hides it" and "tidyCount includes clashes"; update the "lists the three kinds" test.
- [ ] Failing render/action tests in `tests/routes.tidy.test.ts`: the list row shows `Hellblazer #11` linking to `/series/<id>` and both book links; posting `ignore_same_number` hides it; a workId not in that series at that number is a 400.
- [ ] Implement; run `npx vitest run tests/tidy.test.ts tests/routes.tidy.test.ts` and `npm run typecheck`.
- [ ] Roadmap: remove the backlog item, add a done entry. Full `npm test`, e2e; commit `feat: Tidy lists series with two books at one number`.
