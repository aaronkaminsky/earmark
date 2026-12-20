# Single issues in a Volumes series — design

Date: 2026-12-19. Source: ROADMAP item "Mark a Hardcover entry 'single issue, not a volume'" (audit 2026-12-14, item 1).

## Why

Hardcover's comic lists mix single issues ("Crowded #3") with the collected volumes the user reads. The issues take over the main numbering, push the real volumes out as "other edition", inflate progress ("1 of 7"), put an issue in Up next, and feed "Add all missing" (which added six Crowded issues in November). The goal is a library that matches reality, and for these series reality is volumes.

Measured 2026-12-19 on the cached lists of 48 followed series: five have issue entries (Crowded 6, Crossed +100 15, Alex + Ada 15, Ascender 3, The Autumnlands 1), all titled "… #N" and none flagged as compilations. In each of these series Hardcover numbers a volume by its first issue (Crowded Vol. 2 is #7; Crossed +100 Vols. 2 and 3 are #7 and #13).

## Goals

- In a series tracked as **Volumes**, single-issue entries leave the comparison's groups: no main number, no progress, no Next up or Up next, no Add all, no new-release rows.
- They're listed under the comparison's hidden entries with the reason **"single issue"**, and the existing put-back brings one back.
- In a series where issues were set aside, a volume whose title gives its number ("Vol. 2", "Volume 3") takes that number, so Crowded reads 1, 2, 3 and the page stops suggesting "2 → 7".

## Non-goals and anti-goals

- No by-hand "single issue" action; put-back is the only override. (Approach chosen by the user: automatic.)
- Issues mode is unchanged. Someone tracking issues keeps them.
- No renumbering in series without issues: omnibus and deluxe editions number their own volumes (Black Hammer Library Edition Vol. 2 is at #3), and those must not move.
- Hellblazer's *Vol. 14* at #1 is a Hardcover data error, not an issue; out of scope.
- Anti-goal: hiding a real book. A prose title ending "#N" is unlikely but possible; it would show under hidden with its reason, and put-back fixes it.

## Approaches

- **Automatic (chosen):** recognize issues by title in Volumes mode, and renumber volumes from their titles only where issues were found. No clicks, and future issues are handled as they appear.
- **By hand:** a "Single issue" action per entry. About 40 clicks across five series, and new issues reappear on every check.
- **Automatic without renumbering:** progress and order are right, but the series page keeps issue-based numbers and suggests wrong position changes.

## The rules (in `groupSeries`, `app/lib/series-groups.ts`)

1. **Single issue:** in `volumes` mode, an entry is a single issue when its title ends in `#` plus a number (optionally after a comma or spaces, e.g. "Crossed +100, #7", "Crowded #3") and Hardcover does not flag it as a compilation. It is hidden with the new `HiddenReason` `"single issue"` before the other rules run, unless the user put it back (`shown`), in which case it is treated like any other entry.
2. **Volume number from the title:** only when rule 1 hid at least one entry in this series, an entry whose title contains `Vol.`/`Vol`/`Volume` followed by a whole number takes that number as its main number in place of Hardcover's position. Others keep Hardcover's.
3. Everything downstream (comparison, standing/progress, Next up, Up next, Add all, release checks) already reads the grouping, so it follows without changes.

## Left to the builder

- Exact regexes, as long as the five live series sort as described and the fixtures pin the edge cases ("#7" after a comma, a decimal issue "#8.5", a collected edition with "#" in the title but flagged compilation stays).
- Verify against a copy of the live database: the five series' comparisons before and after.
