# Single Issues in a Volumes Series Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In a Volumes series, Hardcover entries titled like single issues leave the grouping (hidden as "single issue"), and volumes take their number from "Vol. N" in their title where issues were found.

**Architecture:** Two rules at the top of `groupSeries` in `app/lib/series-groups.ts`; every consumer (comparison, standing, Next up, Up next, Add all, release checks) reads the grouping and follows unchanged.

**Tech Stack:** TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-19-single-issues-design.md`

## Global Constraints

- Applies in `volumes` mode only; `issues` mode output is unchanged.
- New `HiddenReason` value is exactly `"single issue"`.
- An entry the user put back (`shown` holds its book id) is not hidden as a single issue.
- Title numbers replace Hardcover's position only in a series where at least one entry was hidden as a single issue.

## Review Focus

- A prose series with no "#N" titles: grouping identical to before (existing fixture tests pin this).
- An entry flagged `compilation` whose title ends "#N" stays (a collected edition).
- Every issue put back: none hidden, so no renumbering (Vol. 2 stays at Hardcover's #7).
- Issues mode with the same entries: issues kept, no renumbering.
- An omnibus "Vol. 2" in a series without issues keeps Hardcover's position.

---

### Task 1: Single-issue rule and title numbers

**Files:**
- Modify: `app/lib/series-groups.ts` (`HiddenReason`, `groupSeries`)
- Create: `tests/fixtures/hardcover/series-13035.json` (Crowded, from the live cache: `{"series_by_pk": …}` as the other fixtures)
- Test: `tests/series-groups.test.ts`

**Interfaces:**
- Produces: `HiddenReason` gains `"single issue"`. `groupSeries` signature unchanged.

- [ ] **Step 1: Failing tests** in `tests/series-groups.test.ts`, using the file's `entry()` helper with a `compilation` override as needed:
  - "Crowded: in Volumes mode the issues are hidden and the volumes are 1 and 2" — fixture 13035: `titles(g, "main")` equals `["Crowded, Vol. 1: Soft Apocalypse", "Crowded, Vol. 2: Glitter Dystopia"]`; `member(g, "Crowded, Vol. 2: Glitter Dystopia").position` is 2; `reason(g, "Crowded #3")` is `"single issue"`; six hidden with that reason.
  - "an issue title after a comma or with a decimal is a single issue": entries "Saga, Vol. 1" (1, compilation), "Saga, #7" (7), "Saga #8.5" (8.5), "Saga, Vol. 2" (7, compilation) → both issues hidden "single issue"; main `["Saga, Vol. 1", "Saga, Vol. 2"]` with positions 1 and 2.
  - "a compilation titled with #N is not a single issue": "Saga Deluxe #1" (1, compilation) and "Saga, Vol. 2" (2, compilation) → `g.hidden` is empty.
  - "Issues mode keeps single issues": fixture 13035 in `"issues"` mode → `reason(g, "Crowded #3")` is undefined and `titles(g, "main")` contains "Crowded #3".
  - "a put-back issue stays, and with every issue put back nothing is renumbered": fixture 13035 with `shown` = all six issue ids → no "single issue" hidden; Vol. 2's position is 7.
  - "without issues, a Vol. N title keeps Hardcover's number": "Hammer" (1), "Hammer: Book Two" (2), "Hammer Library Edition, Vol. 2" (3, compilation) → `member(g, "Hammer Library Edition, Vol. 2").position` is 3.

- [ ] **Step 2: Run** `npx vitest run tests/series-groups.test.ts` — Expected: the new tests fail (no "single issue" reason), existing tests pass.

- [ ] **Step 3: Implement** in `groupSeries`: before computing `ownNumbering`, in `volumes` mode split off entries whose title matches `/(^|[\s,])#\s*\d+(\.\d+)?\s*$/` and are not `compilation` and not put back; hide each with `"single issue"` (via `toMember`, as `hide` does) and run the remaining rules on the rest. When any were hidden, `mainNumber` returns the whole number after `/\b(vol\.?|volume)\s*(\d+)\b/i` in the title when present, else the existing value.

- [ ] **Step 4: Run** `npx vitest run tests/series-groups.test.ts tests/series-groups-source.test.ts` and `npm run typecheck` — Expected: all pass, no errors.

- [ ] **Step 5: Commit** `feat: single issues leave a Volumes series' grouping; volumes take their title number`

### Task 2: Live check and roadmap

**Files:**
- Modify: `ROADMAP.md`

- [ ] **Step 1:** On a copy of `data/app.db`, run a throwaway script that calls `loadComparison` (cache only) for Crowded, Crossed +100, Alex + Ada, Ascender and The Autumnlands and prints main titles/positions and hidden "single issue" counts. Expected: no "#N" titles in any main group; Crowded 1, 2; Crossed +100 1, 2, 3; ledger the output summary.
- [ ] **Step 2:** `ROADMAP.md`: remove the "Mark a Hardcover entry 'single issue, not a volume'" backlog item and add a done entry dated 2026-12-19 citing the spec.
- [ ] **Step 3:** `npm test` passes; commit `docs: single issues done on the roadmap`.
