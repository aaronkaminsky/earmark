# Creators as first-class entities

Date: 2026-09-12
Motivating example: `日下秀憲` and `日下秀憲 [Hidenori Kusaka]`, two creator rows for one person,
splitting authorship across the 40-volume Pokémon Adventures series

## Problem

Creators are display-only. `app/routes/_app.works.$id.tsx:27` selects nothing but
`{ name }` and line 121 renders them as joined text. There is no creator route, so a
creator cannot be navigated to, renamed, merged, or attached to a work. The
`work_creator` table carries a `role` column that nothing has ever written.

This blocks three things that are visible in the current library:

- **Missing creators.** 14 works have no `work_creator` row at all (Hellboy,
  Transmetropolitan, the Lord of the Rings film). This is why the series picker has to
  match on title as well as author.
- **Wrong creators.** Two rows for one person split that person's works, and there is no
  way to fix it.
- **Unlabelled roles.** Every one of the 1,169 `work_creator` rows says `author`,
  including colorists and illustrators.

## Data findings

Measured 2026-09-12 against `data/app.db` (859 works, 682 creators, 1,161 `work_creator`
rows). The database is live and these counts drift; the structural findings below were
re-confirmed against it immediately before this spec was committed.

**Re-verified 2026-09-14**, after PRs #46, #48 and #49 landed: 863 works, 682 creators,
1,169 `work_creator` rows, 98 series. Every structural finding below still holds — all
`work_creator` rows are still `role = 'author'`, there are still 14 works with no creator
row, both duplicate pairs are still present (`日下秀憲` ids 8 and 57; `Craig Thompson` ids
179 and 181), and there are still zero `external_id` rows and zero follows with
`creator` as their target. Line numbers cited in this spec were refreshed in the same pass.

**All 1,169 rows are `role = 'author'`.** Three queries depend on that uniformity:
`seriesAuthors` (`app/lib/releases.server.ts:46-53`), which drives release matching, and
both series pickers (`app/lib/series.server.ts:162` and `:418`).

**Six creators carry a bracketed or parenthetical qualifier**, five of them MARC-style
inverted headings:

| id   | name                                  |
|------|---------------------------------------|
| 693  | Andrade, Gabriel (Comic book artist)   |
| 344  | Fink, Joseph (Fiction writer)          |
| 692  | Ortiz, Rafael (Comic book artist)      |
| 577  | Powers, Mark (Comics author)           |
| 1017 | Rollins, Danielle (Author)             |
| 57   | 日下秀憲 [Hidenori Kusaka]              |

**Automatic duplicate detection is not viable.** A prefix/containment heuristic over
normalised names returns six pairs, of which only two are real:

| pair                                                        | verdict                    |
|-------------------------------------------------------------|----------------------------|
| `Craig Thompson` / `Craig Thompson ` (trailing space)        | duplicate                  |
| `日下秀憲` / `日下秀憲 [Hidenori Kusaka]`                      | duplicate                  |
| `John Romita` / `John Romita Jr.`                            | **false positive** — father and son |
| `Emily Croy` / `Emily Croy Barker`                           | **false positive**         |
| `Kareem Abdul-Jabbar` / `Kareem Abdul-Jabbar & Anna Waterhouse` | different defect — two people in one row |
| `Kareem Abdul-Jabbar` / `Kareem Abdul-Jabbar Anna Waterhouse`  | different defect           |

A suggestion widget built on this would propose merging John Romita Jr. into his father —
precisely the destructive misclick the ROADMAP's undo item warns about. It would also miss
the format-variant case entirely: `Powers, Mark (Comics author)` and `Mark Powers` are one
person, and no prefix rule relates them.

The multi-person rows need no separate "split" feature. With per-work add and remove, you
detach the mashed row and attach the two real creators.

**No migration is needed.** `creator`, `work_creator` (with `role` already in its primary
key), the FTS triggers `creator_fts_ai`/`au`/`ad`, and the `external_id` and `follow` enum
values for `creator` all exist. There are 0 `external_id` rows with
`entity_type = 'creator'` and 0 follows with `target_type = 'creator'`.

## Decisions

1. **Creators become first-class: index route, detail route, editing, merge.** Chosen over
   a detail-only route (strands the merge UX, and gives no way to reach a zero-work
   creator) and over work-page-only editing (merge has nowhere to live).
2. **Follow semantics are out of scope — but the dependency has since reversed.**
   `follow.targetType` already allows `creator`. This spec still builds no follow UI.

   **Rewritten 2026-09-14.** The release-matching brainstorm this decision deferred to has
   now happened and shipped (`docs/superpowers/specs/2026-09-13-release-triage-inbox-design.md`,
   PR #49). It concluded that a series follow genuinely is an author follow and cannot be
   filtered into a series follow, so the two concepts get split: **"follow this author" is
   the agreed next feature, and it is blocked on this spec's routes** — `follow.targetType`
   has allowed `creator` all along, but there is nowhere to put a Follow button until
   `/creators/:id` exists. So creator follows are not deferred pending a decision any more;
   they are queued behind this work.

   Two consequences for whoever builds them: the inbox groups by **follow**, not series, so
   author follows appear there without changing the page — but `listInboxCandidates`
   currently hard-filters `f.target_type = 'series'` and inner-joins `series` for the group
   header, so that query is the thing to change. And `addReleaseToLibrary` treats
   `follow.targetId` as a series id behind a `targetType === "series"` guard added in #49.

   The follow-state spec noted here as "in flight" landed as PR #46: the status vocabulary
   is now `active | archived`, and dismissed suggestions live in `follow_suppression` —
   which is why `mergeCreators` gains step 5 below.
3. **Roles become visible and editable, but matching behaviour is preserved.** The three
   `role = 'author'` filters are relaxed to ignore role, so labelling a colorist correctly
   does not silently drop them from release matching. The alternative — leaving the filters
   in place, making role a noise-reduction lever — is deliberately left to the follows
   brainstorm rather than decided here.
4. **Merge is manual only, initiated from a creator's page.** No suggestion widget and no
   heuristic, per the data findings above.
5. **No undo for creator merge.** Consistent with `mergeWorks`. The existing series-merge
   undo is a single slot (`mergeSeries` clears `seriesMergeUndo` before every insert), so
   it would not cover a sequence of merges anyway; a database backup is the stronger
   guarantee. The ROADMAP's undo item stays open for the dashboard's *suggested* merges,
   which are unreviewed and misclickable in a way that these are not.
6. **No `/creators/new`.** Creators come into being by being attached to a work. Unlike
   series, there is no workflow that needs an empty one.

## Design

### `app/lib/creators.server.ts` (new)

Mirrors `app/lib/series.server.ts`.

- `listAllCreators(db, { q, sort, dir })` — name and work count; same shape as
  `listAllSeries`, including a filter for creators with zero works
- `creatorDetail(db, id)` — the creator plus their works grouped by series, with each
  work's role
- `creatorsNotOnWork(db, workId, q)` — mirrors `seriesNotContainingWork`, but capped.
  `seriesNotContainingWork` returns everything when `q` is empty, which is tolerable at 98
  series and is not at 681 creators. Both this and the merge picker return at most 50 rows,
  ordered by work count descending then name, and the UI says when results were truncated.
- `addCreatorToWork(db, workId, name, role)` — find-or-create, then link. One field serves
  both "attach the existing Mike Mignola" and "create this person". Matching is on the
  name **trimmed, internally whitespace-collapsed, and compared case-insensitively** —
  deliberately *not* `normalizeSeriesName`, which also strips punctuation and a leading
  article. Punctuation matters in names: stripping it would relate `Romita, John` to
  `John Romita` only by accident while risking over-collapse elsewhere. This rule fixes the
  `Craig Thompson ` class on the way in and relates nothing else.
- `removeCreatorFromWork(db, workId, creatorId, role)`
- `setWorkCreatorRole(db, workId, creatorId, fromRole, toRole)` — delete plus insert, since
  `role` is part of the primary key
- `renameCreator(db, id, name)` — refuses a name that already exists rather than silently
  merging, so a 40-work operation cannot happen as a side effect of a typo fix. For
  `Craig Thompson ` the correct path is merge, and the error says so.
- `deleteCreator(db, id)` — refuses if the creator has any works
- `mergeCreators(db, targetId, sourceId)`

`mergeCreators` runs inside `db.transaction()`, matching `mergeSeries` and `mergeWorks`.
Order matters because `foreign_keys = ON`:

1. Repoint `work_creator` rows to the target with `onConflictDoNothing`. A work crediting
   both rows collapses to one; a work crediting the person as both author and illustrator
   keeps both, since `role` is in the primary key.
2. Delete the source's remaining `work_creator` rows.
3. Repoint `external_id` where `entityType = 'creator'`. None exist today; one statement.
4. Repoint `follow` where `targetType = 'creator'`, handling a conflict against
   `unique(targetType, targetId)` if both creators are followed. None exist today, but this
   becomes live when the deferred follows work lands.
5. Repoint `follow_suppression` where `targetType = 'creator'`, with the same conflict
   handling — it carries `uniqueIndex("follow_suppression_target").on(targetType, targetId)`.
   **Added 2026-09-14.** This table did not exist when this spec was written; PR #46
   introduced it, keyed `(target_type, target_id)` deliberately so creator follows could
   reuse it. Omitting this step strands a suppression on a deleted creator id. Zero creator
   suppressions exist today (all 7 are `series`), so it is latent — but the identical
   omission in the follow-state work cost a review round, and `deleteSeries`/`mergeSeries`
   had to be amended for it in PR #48. Every table keyed by an entity id must be listed
   here; when a sixth appears, this step is the checklist it belongs on.
6. Delete the `creator` row. FTS cleans up via the `creator_fts_ad` trigger.

### `app/routes/_app.creators.tsx` (new)

The index, mirroring `/series`: a `q` name filter, sort by name or work count, a direction
toggle, and a filter for creators with no works. Each row links to the detail page.

### `app/routes/_app.creators_.$id.tsx` (new)

Three blocks, following the intent pattern in `_app.series_.$id.tsx`:

- **Rename** (`intent=rename`)
- **Works** — grouped by series, each showing its role
- **Merge** (`intent=merge_creator`) — a GET filter narrowing a `<Select>` of other
  creators, like the work page's `add_to_series` block. The absorbed creator is the one
  picked; the page's own creator survives. The button names the work count being moved
  ("Merge 'Craig Thompson ' — 3 works — into this creator") so a large merge cannot happen
  without the number being visible.
- **Delete** (`intent=delete_creator`) — rendered only at zero works

### `app/routes/_app.works.$id.tsx` (changed)

- The loader's `creators` select (line 27) returns `id` and `role` as well as `name`
- Creator names become links to `/creators/:id`, showing role when it is not `author`, each
  with a remove button (`intent=remove_creator`) and a role `<Select>`
  (`intent=set_creator_role`)
- An add block (`intent=add_creator`) copying the `add_to_series` layout at lines 138-150:
  a name input, a role select, a button

### Role filter relaxation

Remove `AND wc.role = 'author'` from `app/lib/series.server.ts:162` and `:418`. Both group
by `w.id` and read creators through `MIN()`, so duplicate join rows collapse and behaviour
is unchanged.

`seriesAuthors` (`app/lib/releases.server.ts:46`) needs more care. It counts
`work_creator` rows and orders `n DESC … LIMIT 3`. Once a person can hold two roles on one
work they count twice, inflating their rank and potentially pushing a real co-author out of
the top three — silently changing which authors get searched. Removing the filter therefore
requires changing `count(*)` to `count(DISTINCT sw.work_id)`. This is part of the change,
not a follow-up.

### Entry points

`AppShell.tsx:6-13` gains a Creators link. That makes seven top-level nav links, which
strengthens the existing ROADMAP item about moving Import and Export into an overflow menu
— but that item should wait for the UX/UI refresh brainstorm rather than being done here.

### Error handling

Route conventions follow the existing `throw new Response(..., { status })` style.

- Rename to an existing name → 400, naming the conflict and pointing at merge
- Merge a creator into itself → no-op, matching `mergeSeries` and `mergeWorks`
- Any intent naming a missing creator → 404
- Add with an empty or whitespace-only name → 400
- Remove or re-role a creator not linked to *this* work → 404. Every per-work intent
  validates the link, not merely the id — the same scoping lesson already applied to the
  import routes (`_app.import_.$batchId.tsx:77`)
- Delete a creator that has works → 400. The UI hides the button; the action guards
  independently.

## Testing

Matches the current layout: unit and route tests under `tests/`, Playwright specs under
`e2e/`, no component tests.

- `tests/creators.server.test.ts` — find-or-create normalisation; merge collapsing a work
  that credits both rows; merge preserving two rows when roles differ; merge repointing
  `external_id` and `follow`; rename collision; delete guard
- `tests/routes.creators.test.ts`, `tests/routes.creators-detail.test.ts` — loaders and
  each action intent, including the link-scoping guards
- `tests/routes.works-detail.test.ts` — extended for the three new intents
- A `seriesAuthors` test asserting the `count(DISTINCT …)` fix: a creator credited twice on
  one work must not outrank a creator credited on two works
- `e2e/creators.spec.ts` — add a creator to a creatorless work, follow the link to the
  creator page, merge another creator in

`e2e/series-pickers.spec.ts` already exercises both series queries touched by the role
relaxation, so that change has regression coverage without new e2e work.

## Out of scope

- **Creator follows.** Deferred to the release-matching brainstorm; see decision 2.
- **Undo for creator merge.** See decision 5.
- **Automatic duplicate-creator detection.** See the data findings.
- **Splitting a multi-person creator row.** Covered by per-work add and remove.
- **Retitling works.** The six remaining same-title groups (`Runaways` ×4,
  `Adventure time` ×4, and four pairs) are SJPL-truncated titles, not duplicates. They need
  a title edit, which this spec does not add.
- **Backfilling the 14 creatorless works or merging the known duplicate rows.** This spec
  builds the tools; using them is a separate pass.
