# Series Management — Design Spec

**Date:** 2026-07-19
**Status:** Approved design, pre-implementation
**Parent context:** Post-Phase-2 real-world walkthrough findings

## Problem

Phase 3 shipped series merge (manual + automatic startup repair) and Phase 2 shipped follows, but three basic series-management gaps surfaced during hands-on use of the real app:

1. There is no way to browse all series at once — a series is only reachable one at a time via the library table's series column or via `/follows`.
2. There is no way to rename a series once created.
3. A merge is permanent and destructive — `mergeSeries` deletes the source series row and repoints its works/follow/releases to the target, with no way to undo a mistaken merge.

## Scope

This is the first of three slices from the post-Phase-2 backlog (agreed sequencing: features first, styling last). This slice covers series list, rename, and undo-merge only. Explicitly out of scope for this slice: work `mediaType` editing, unfollow UX, import movie-detection improvements, and the app-wide styling pass — each is its own later slice.

## Decisions (from design interview)

| Topic | Decision |
|---|---|
| Undo history depth | Single-slot undo — only the most recent merge is undoable, overwritten by the next merge. No multi-entry history UI. |
| Rename collision | Reject with a 400 pointing at merge as the correct tool. A rename never silently combines two series' data. |
| Undo placement | An "Undo merge of X" action on the **target series' detail page**, shown only when a pending undo snapshot's target matches that series. No banner, no involvement on the `/series` list page. |
| Merge internals | `mergeSeries`'s existing delete/repoint behavior is untouched (it's shipped and running against real data) — undo is purely additive: a snapshot captured alongside the existing transaction. |

## Series list page (`/series`)

New route. A sortable table of every series: name (links to the series detail page), media type, work count, follow status (`active` / `paused` / `dropped` / "not followed"). A text search box filtering by name (simple substring match — series counts are small, no need for FTS here). Sortable by name, media type, and work count, following the existing library table's sort-link pattern (`app/routes/_app._index.tsx`). Nav gains a "Series" link.

## Rename a series

A rename control on the series detail page (`/series/:id`), alongside the existing merge control — a new `intent=rename` branch on that route's existing action. Submitting a new name:
- Validates non-empty.
- Checks the `(name, mediaType)` unique constraint against *other* series (excluding itself). On collision: 400, with an error message pointing at the merge control as the correct action.
- On success: updates `series.name` and redirects back to the same series page.

## Undo merge

### Data model

New table `series_merge_undo` — at most one row at any time (each merge deletes the prior row, if any, before inserting its own snapshot):

```
series_merge_undo
  id                integer PK
  source_name       text        -- source series' name, for recreating it
  source_media_type text        -- source series' mediaType, for recreating it
  target_series_id  integer     -- FK to series; the merge's target
  moved_work_ids    text        -- JSON array of {workId, position} that were on the source before merge
  repointed_follow_id  integer  -- nullable; set when source had a follow and target didn't (same follow row, just repointed — case A)
  deleted_follow_status      text     -- nullable; set when both source and target had a follow (source's follow row was deleted — case B)
  deleted_follow_last_checked_at  text -- nullable; source follow's lastCheckedAt at merge time (case B)
  moved_release_ids  text        -- nullable JSON array of release.id; the specific release rows repointed from source's deleted follow to target's follow (case B)
  created_at        text
```

`repointed_follow_id` and the `deleted_follow_*`/`moved_release_ids` group are mutually exclusive (matching `mergeSeries`'s two existing follow-handling branches); both are null when the source had no follow at all.

### Capturing the snapshot

`mergeSeries(db, targetId, sourceId)` gains one additive step inside its existing transaction, after it has determined which follow-handling branch applies (source-only follow repointed vs. both-followed/source-follow-deleted) but before the source series row is deleted:
1. Delete any existing `series_merge_undo` row (single-slot: this merge's snapshot replaces whatever was there).
2. Read the source series' `name`/`mediaType` and the source's `seriesWork` rows (`workId`, `position`) — captured before they're repointed to target — to build `moved_work_ids`.
3. Record whichever follow case applied (or neither), reusing `targetFollow`/`sourceFollow` already resolved by the existing follow-handling logic. Case B needs one new read before the existing repoint runs: `mergeSeries` currently repoints releases with a blind `UPDATE release SET follow_id = ... WHERE follow_id = sourceFollow.id` (no prior `SELECT`), so capturing `moved_release_ids` requires reading those release ids first — the only new query this feature adds to `mergeSeries`.
4. Insert the snapshot row.

This makes the snapshot correct for *both* callers of `mergeSeries` — the manual UI merge action and the automatic startup `mergeDuplicateSeries` repair — with no special-casing.

### Undoing

`undoLastMerge(db)`:
1. Read the single `series_merge_undo` row. None → throw (route surfaces this as "nothing to undo," should be unreachable via UI since the button only renders when a row exists).
2. Verify the recorded `target_series_id` still exists (it could have since been merged into something else by a later merge) — if not, throw a clear "target series has since changed, can't undo" error.
3. In one transaction:
   - Insert a new `series` row: `name = source_name`, `mediaType = source_media_type` → get its new id.
   - For each `{workId, position}` in `moved_work_ids`: delete the `(target_series_id, workId)` seriesWork row and insert `(newSourceId, workId, position)`.
   - If `repointed_follow_id` is set: `UPDATE follow SET target_id = newSourceId WHERE id = repointed_follow_id`.
   - Else if `deleted_follow_status` is set: insert a new `follow` row (`targetType: "series"`, `targetId: newSourceId`, `status: deleted_follow_status`, `lastCheckedAt: deleted_follow_last_checked_at`), then `UPDATE release SET follow_id = <new follow id> WHERE id IN (moved_release_ids)`.
   - Delete the `series_merge_undo` row (single-use: undoing consumes the slot).
4. Return the new source series id, for redirecting to its detail page.

### Route

Series detail page (`app/routes/_app.series.$id.tsx`) loader additionally checks for a pending `series_merge_undo` row whose `target_series_id` equals the current series id, and returns its `source_name` if present. The component conditionally renders "Undo merge of `{source_name}`" as a form button (new `intent=undo_merge`) near the existing merge control. The action calls `undoLastMerge` and redirects to the newly recreated source series.

## Testing

- **Unit (`series.server.ts`):** snapshot capture for both follow cases (repointed vs. deleted-follow) and the no-follow case; undo reconstructs the series/works/follow/releases correctly for each case; undo after the target was itself later merged away throws the clear error; a second merge overwrites the first merge's snapshot (single-slot); undo consumes the slot (a second undo attempt with nothing pending is a no-op/error).
- **Unit (rename):** collision rejected with 400; successful rename persists and is reflected on reload.
- **Unit (series list query):** sorting, name search, work-count and follow-status columns.
- **Routes:** rename action (success + collision); undo action (success, wrong-target error, nothing-to-undo error); `/series` loader (sort params, search param).
- **E2E:** merge two series → undo appears on the target → undo → source series reappears with its original works; rename a series → collision rejected → successful rename reflected in the list and detail page; `/series` list page shows and links to all series.

## Acceptance

On the real corpus: merge two series, confirm "Undo merge of X" appears on the target and correctly restores the source series (same works, same positions, same follow/release state if any); rename a series and confirm collision rejection against an existing name; browse `/series` and find every series without going through the library table.
