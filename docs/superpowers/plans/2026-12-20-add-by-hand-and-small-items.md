# Add by Hand and Small Items Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hand-add form with ISBN; "Added … from …" line; visible Look up; Add on creator releases.

**Spec:** `docs/superpowers/specs/2026-12-20-add-by-hand-and-small-items-design.md`

## Review Focus

- Hand-add with an ISBN already in the library opens that book, creates nothing.
- Hand-add with a title that matches an existing book still creates a new one.
- Hand-add "read" records a read event; "want to read" doesn't.
- A book with an import item and a later release row says "from the library import" (earliest wins).
- A creator group's rows have no "Library only" button; a series group's rows keep all three.

---

### Task 1: Add by hand
`app/lib/catalog.server.ts` `addBookByHand(db, input: { title; authors: string[]; year: number | null; isbn: string | null; status; seriesId: number | null; position: number | null }): { workId: number; created: boolean }`; Add page intent `add_by_hand` (400 with message on missing title, bad year/number, invalid ISBN, unknown series); loader adds `bookSeries: {id,name}[]`. Tests in `tests/catalog.test.ts`-style file and `tests/routes.add.test.ts`. Commit.

### Task 2: Added from
`app/lib/added-from.server.ts` `addedFrom(db, workId): { at: string | null; from: string | null }`; book page shows `Added <date> <from>` under the title; Editions & history hidden when empty. Tests + commit.

### Task 3: Releases
`ReleasesInbox` Look up text link; creator groups show Add (`add_library`) + Other series…. Render tests + commit. Roadmap updates; full npm test, typecheck, e2e.
