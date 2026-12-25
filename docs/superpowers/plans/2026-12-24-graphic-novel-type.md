# Graphic Novel Type Implementation Plan

> Executed natively, task by task, test first. Spec: `docs/superpowers/specs/2026-12-24-graphic-novel-type-design.md`

**Goal:** Graphic novels are their own type, series can hold any type and be given one by hand, and the existing
library is sorted from a reviewed list.

**Architecture:** `app/lib/media.ts` owns the types and `isReading`. `app/lib/series-type.server.ts` works out a series'
type and family in SQL. `app/lib/graphic-novels.server.ts` owns labels, the rule for new books and the Tidy up list.

## Global constraints

- Migration 0029, `when` later than 1798051764699: `work.comic_label`, `work.type_own`, `series.type_own`, all
  `integer DEFAULT false NOT NULL`. No existing type changes in the migration.
- No check on `"book"` may remain where "something you read" is meant.
- The label script reads only `provider_cache` and changes only `comic_label`.

## Review focus

- A series the user set to Book, holding mostly graphic novels, after a restart: still Book.
- A movie series and a book series with the same name: never merged or matched automatically.
- An old book looked up again after the migration gets a label but keeps its type until the user decides.
- A series merge undone: a type the user had set comes back.
- Undo in Tidy up after some books were changed elsewhere: only books still as the button left them go back.

## Tasks

1. **Types.** `MEDIA_TYPES`, `SERIES_TYPES`, `isReading`, `READING_SQL`, labels, icons, schema, migration.
   Tests: `tests/media.test.ts`, `tests/migrations.test.ts`.
2. **Series types.** `seriesTypeSql(alias)`, `seriesTypeOf(db, id)`, `setSeriesType(db, id, type | null)`,
   `familyOf`, `seriesFamilies(db)`. `createSeries`, `mergeDuplicateSeries`, `ingestCandidate`, release checks and series
   suggestions match by family. `restampSeriesMediaTypes` goes: the worked-out type replaces it, and it would overwrite
   the user's choice at every start. Any work can join any series by hand. Tests: `tests/series-type.test.ts`, `tests/series.test.ts`.
3. **Reading checks.** Details lookup, scans, suggestions, creators expected, the book page. Tests run each for both types.
4. **Labels and new books.** `hasComicLabel(labels)`, `sortNewBook(db, workId)` called when a book is looked up or joins a
   series. New means added in the last 7 days. Merge and `set_type` carry `type_own`. Tests: `tests/graphic-novels.test.ts`.
5. **Tidy up.** `graphicNovelQuestions(db)`, `makeGraphicNovels`, `settleBooks`, `undoSorting`; section component; badge count.
6. **Pages.** Library filter and labels, Series type filter, series type picker, New series, Add by hand.
7. **Label script** `scripts/label-comics-2026-12.ts`, checked on a copy of the library.
8. e2e, full checks, roadmap, PR.
