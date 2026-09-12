# Simplify the series follow state model

Date: 2026-09-12
Motivating measurement: of 34 series follows in `data/app.db`, 26 are `active`, 8 are `dropped`,
and **0 are `paused`** — a state that has existed since the first migration and has never once been
used, because it does exactly what `dropped` does

## Problem

`follow.status` offers three values — `active`, `paused`, `dropped` (`app/db/schema.ts:105`,
`app/lib/follows.server.ts:5`) — and the user is asked to choose between them in a dropdown on two
separate pages. Only one of the three does anything.

**`paused` and `dropped` are behaviorally identical.** Every consumer tests for `active` and treats
everything else the same: release checks (`app/lib/releases.server.ts:180-182`), the weekly stale
sweep (`:186-192`), the dashboard "Next up" widget (`app/lib/dashboard.server.ts:6-8`). The only
code that distinguishes them is sort order (`app/lib/follows.server.ts:29`,
`app/lib/series.server.ts:13`) and a filter label (`app/routes/_app.series.tsx:17-23`). The
dropdown presents a choice with no consequence.

**Dismissing a suggestion and finishing a series land in the same bucket.** The dashboard's Dismiss
button on a suggested follow writes `dropped` (`app/routes/_app._index.tsx:82`), so a series the
user never followed becomes indistinguishable from one they followed and gave up on. Both then
appear on /follows. In the live data the two origins are still separable by accident: 7 of the 8
`dropped` rows have `last_checked_at IS NULL` and zero releases (Who HQ, three Pokémon series,
Adventure Time, A Series of Unfortunate Events, Olympus Bound) and are dismissals; the eighth
(Chronicles of Narnia, checked 2026-08-23, 87 release rows) is a real abandoned follow.

**The two pages disagree about what `dropped` means.** The series detail page treats it as
not-followed and renders a "Follow" button (`app/routes/_app.series_.$id.tsx:239-251`); /follows
renders the same row with a dropdown reading "dropped" (`app/routes/_app.follows.tsx:73`).

**Suppression is permanent and invisible.** `suggestedFollows` excludes any series with a follow
row at all (`app/lib/follows.server.ts:41`), so dismissing one suggestion silences that series
forever, with no indication that it happened and no way to reverse it except finding the row on
/follows.

**Follows appear without being asked for.** "Find missing books" creates an `active` follow as a
side effect (`app/lib/releases.server.ts:236-239`), as does the new-series form's checkbox
(`app/routes/_app.series_.new.tsx:61`). Neither says so.

## Approach

Two states, and a separate mechanism for suppression.

`follow.status` becomes `active | archived`. `active` keeps its exact current meaning and its 26
existing rows, so no data moves for the common case. `archived` absorbs `paused` and genuinely
dropped follows: no checks, not suggested, off /follows, but still reachable.

Suppression moves out of the follow table entirely, into `follow_suppression`, keyed
`(target_type, target_id)` — the same addressing `follow` uses. Dismissing a suggestion records a
suppression and creates no follow, so "follows" means only things deliberately followed.

Two alternatives were considered and rejected. Replacing the enum with a boolean `watching` column
rewrites every status query and both sort orders for no gain, and leaves nowhere to put a future
third state. Remapping the UI without a migration ships fastest but keeps dismissals writing follow
rows, so the confusion survives into the planned author-follow work.

Keying suppression by `(target_type, target_id)` rather than adding a column to `series` is the one
piece of forward design here: `ROADMAP.md:55-56` anticipates creator follows, and this shape covers
"don't suggest this author" with no further migration.

## Data model

```sql
CREATE TABLE follow_suppression (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  target_type text NOT NULL,
  target_id integer NOT NULL,
  created_at text DEFAULT (datetime('now')) NOT NULL
);
CREATE UNIQUE INDEX follow_suppression_target ON follow_suppression (target_type, target_id);
```

`follow.status` narrows to `["active", "archived"]` in `app/db/schema.ts:105`, as does
`seriesMergeUndo.deletedFollowStatus` (`:63`) and the three inline copies of the union type in
`app/lib/series.server.ts:67,291,309`. `FOLLOW_STATUSES` in `app/lib/follows.server.ts:5` narrows
to match.

`follow.status` carries **no CHECK constraint** in SQLite (`drizzle/0000_flat_master_mold.sql:48-55`)
— the enum is enforced only by TypeScript. The migration therefore needs no table rebuild.

## Migration (`drizzle/0008_*.sql`)

Migrations run at every startup, including for `createTestDb()` (`app/db/client.server.ts:18`), so
this must be idempotent and a no-op on an empty database.

1. Create `follow_suppression` and its unique index.
2. Insert a suppression row for every `dropped` series follow with `last_checked_at IS NULL` and no
   rows in `release`, then delete those follows. Converts the 7 dismissals.
3. `UPDATE follow SET status = 'archived' WHERE status IN ('paused', 'dropped')`. Converts Narnia,
   and any `paused` row that appears before this ships.
4. The same remap on `series_merge_undo.deleted_follow_status`, whose stored snapshot can hold the
   retired values and is read back by the merge-undo restore path
   (`app/lib/series.server.ts:291`).

Step 2 runs before step 3 so the heuristic still sees `dropped`.

## Behavior

| | active | archived | suppressed | no row |
|---|---|---|---|---|
| Weekly release check | yes | no | no | no |
| Dashboard "Next up" | yes | no | no | no |
| Listed on /follows | yes | no | no | no |
| Eligible for suggestion | no | no | no | yes |
| Its releases shown on /releases | yes | yes | n/a | n/a |

The release listing queries (`app/lib/releases.server.ts:276-308`) stay status-blind: archiving a
series stops future checks but leaves already-found candidates on /releases, which remains an inbox
to triage. `suggestedFollows` (`app/lib/follows.server.ts:33-45`) gains one `NOT EXISTS` against
`follow_suppression` alongside its existing one against `follow`.

## UI

The three-option `<Select>` is what makes this feel clunky, and it goes away on both pages. /follows
(`app/routes/_app.follows.tsx:70-75`) and the series detail page
(`app/routes/_app.series_.$id.tsx:239-251`) get a single button: **Archive** when active, **Resume
watching** when archived, **Follow** when there is no row. The series page's existing treatment of
`dropped` as not-followed becomes correct rather than accidental.

/follows lists active follows only. Archived series stay reachable through the follow filter on
/series, whose `FOLLOW_FILTERS` (`app/routes/_app.series.tsx:17-23`) becomes
`active | archived | none`.

The dashboard's Dismiss on a suggestion (`app/routes/_app._index.tsx:82`) writes a suppression
instead of a follow.

"Find missing books" keeps creating an `active` follow (`app/lib/releases.server.ts:236-239`) —
`release.follow_id` is NOT NULL, so candidates need a follow to hang off — but the page now says so
in its result message: "Now watching <series> for new books."

## Testing

TDD throughout. New coverage:

- The migration, against a seeded pre-migration database containing both `dropped` shapes plus a
  `paused` row, asserting the dismissal becomes a suppression with its follow gone, and the checked
  follow becomes `archived` with its releases intact.
- The migration re-run on an already-migrated database, asserting no change.
- `suggestedFollows` skipping a suppressed series, and still skipping a followed one.
- Archive → resume round-trip preserving `last_checked_at` and releases.
- Dashboard Dismiss creating a suppression and no follow row.
- "Find missing books" surfacing the now-watching message.

Existing status literals need updating in `tests/follows.test.ts`, `tests/routes.follows.test.ts`,
`tests/routes.series.test.ts`, `tests/dashboard.test.ts`, `tests/releases.test.ts`, plus any e2e
spec that drives the follow dropdown.

## Out of scope

- Author-vs-series follow matching and the release noise it causes (`ROADMAP.md:56`). This design is
  deliberately shaped to survive that split, not to perform it.
- The `release` table's global `unique(provider, provider_ref)` defect (`ROADMAP.md:64`).
- Snooze or any time-based resurfacing of dismissed suggestions.
- Creator follows themselves (`ROADMAP.md:55`); only the suppression key anticipates them.

## Open question

Naming: this spec uses `active` / `archived`, which keeps all 26 existing `active` rows untouched
and renames only the terminal state. The alternative considered was `watching` / `done`, which reads
more plainly but rewrites every row and every query literal. Changing this is a one-line edit to the
migration plus the schema union.
