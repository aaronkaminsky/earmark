# Foreign-language release filtering

Date: 2026-07-24
Backlog line: "Filter foreign-language editions out of suggested releases" (`ROADMAP.md`)

## Problem

The release check surfaces foreign-language editions of a followed series' books as if they
were new releases. This is confirmed in the real corpus, not hypothetical: of the 23 rows in
`release`, one of the 7 the user dismissed is

    dismissed  openlibrary  2010  Codex Alera 02. Im Schatten des Fürsten

the German edition of *Academ's Fury*, surfaced under the Codex Alera follow.

PR #21 changed `checkFollow` to search providers by author rather than by series name. That is
what made release detection work at all, but it also means every foreign translation in an
author's catalog is now a candidate, so this noise source is broader than it was before.

## Data findings

These drove the design and were established against live APIs before any code was written.

### The language field alone does not solve this

Open Library reports **no language data at all** for the German work that caused the bug —
absent from `search.json`, from `/works/OL20274948W.json`, and from its `editions.json`.

Pulling the full `author:"Jim Butcher"` search that the release check actually runs:

| language | year | title                    |
|----------|------|--------------------------|
| ABSENT   | 2026 | Twelve Months            |
| ABSENT   | 2026 | Paranormal Payback       |
| eng      | 2026 | Out Law                  |
| ABSENT   | 2023 | The Aeronaut's Windlass  |
| ABSENT   | 2018 | Im Auftrag des Yeti      |
| ABSENT   | 2017 | Drobna przysluga         |
| ABSENT   | 2017 | Akta Dresdena. Zdrajca   |

Every foreign title is `ABSENT`, and so are many genuine English ones including two 2026
releases. Therefore, for Open Library:

- A **lenient** rule (drop only when language is present and excludes English) catches 0 of 4
  foreign titles. Useless.
- A **strict** rule (require explicit English) catches 4 of 4, but also drops ~10 legitimate
  English entries including both 2026 ones — precisely the new releases this app exists to
  surface. Confirmed server-side too: `author:"Jim Butcher" language:eng` returns 98 results
  and excludes every language-less record.

Google Books is the opposite: `volumeInfo.language` was populated on 20 of 20 results (as a
2-letter `en`), queried with the app's configured `GOOGLE_BOOKS_API_KEY`. The anonymous quota
was exhausted, as it was during the PR #21 investigation.

### ISBN registration group is the stronger signal for Open Library

Checked against the same 25 real results:

- **4 of 4 foreign titles caught.** `Im Auftrag des Yeti` → `9783867623056` (978-3, German);
  `Drobna przysluga` → `9788374806824` (978-83, Poland); `Akta Dresdena. Zdrajca` →
  `9788374808293` (978-83, Poland); `Codex Alera 02. Im Schatten des Fürsten` →
  `9783442265848` (978-3, German).
- **0 false positives**, including on the language-less English titles a strict rule would
  have eaten: `Twelve Months` → 978-0, `Paranormal Payback` → 978-0, `Warriorborn` → 978-1,
  `Instinct` → 979-8 (Amazon KDP).

This data already sits in `WorkCandidate.isbns`, so it costs no extra API calls.

## Decisions

**Flag, do not drop.** Language is recorded on the release row and used to hide rows in the
default view; no candidate is ever discarded for its language. A wrong guess is then
recoverable by the user rather than invisible. This is the core constraint the rest of the
design serves.

**Two signals with explicit precedence.** A provider-declared language always wins; ISBN
inference only fills a null. A German-published English edition that declares `en` stays
English.

**Denylist, not allowlist.** Groups 978-93 (India) and 978-9971 (Singapore) publish heavily in
English, so an allowlist of English groups would quietly flag them as foreign. Unlisted groups
resolve to unknown, never to foreign.

**Unknown is not foreign.** `isNonEnglish(null) === false`. This is what makes "flag, don't
drop" true rather than nominal.

## Design

### `app/lib/language.ts` (new)

A pure module — no DB, no network. Its own file rather than joining `normalize.ts`, because
the registration-group table is bulky and unrelated to that file's title/name/ISBN-shape
helpers.

```ts
export function languageFromIsbns(isbns: string[]): string | null
export function normalizeLanguageCode(raw: string): string | null   // "eng" | "en" -> "en"
export function pickLanguage(codes: string[]): string | null        // English wins if present
export function resolveCandidateLanguage(c: WorkCandidate): string | null
export function isNonEnglish(language: string | null | undefined): boolean   // nullish -> false
```

Registration-group denylist (group → language): `2→fr`, `3→de`, `4→ja`, `5→ru`, `7→zh`,
`80→cs`, `82→no`, `83→pl`, `84→es`, `85→pt`, `87→da`, `88→it`, `89→ko`, `90→nl`, `91→sv`,
`94→nl`, `972→pt`, and `979-10→fr`. Anything unlisted — including 978-0, 978-1, 979-8, and
978-93 — resolves to `null`.

A candidate with several ISBNs (Open Library work records aggregate editions; `Battle Ground`
carries 12) resolves to foreign only when **every** ISBN falls in a denied group, so a work
with both a German and a US edition stays visible.

### Providers

`WorkCandidate` gains `language?: string`.

- `googlebooks.server.ts`: read `volumeInfo.language`, already a 2-letter code.
- `openlibrary.server.ts`: add `language` to the `fields=` query parameter — it is currently
  omitted, so the field is not merely unused but never fetched — and resolve the returned
  array through `pickLanguage`, normalized from MARC 3-letter to 2-letter.

Open Library returns language as an array that is sometimes multi-valued: the live
`author:"Adrian Tchaikovsky"` search returns `["ita","eng"]` for *Terrible Worlds*. Taking the
first entry would resolve that to Italian and hide a title that has an English edition, so
`pickLanguage` mirrors the multi-ISBN rule — **English wins whenever it appears in the set**,
and only an all-foreign set resolves to foreign. Google Books returns a single scalar code and
is unaffected.

### `app/lib/releases.server.ts`

`isSeriesEntry` is **not** modified. It answers "does this candidate belong to the series,"
and language is not part of that question. The only change is in `checkFollow`: resolve the
language and store it on the insert. Because nothing is dropped, the release check's recall is
provably unchanged.

`listReleases` adds `r.language` to its `SELECT` and is otherwise unchanged.

### Schema

`release` gains a nullable `language` text column. Unlike PR #20's TS-only enum change, a new
column needs a real SQL migration: `drizzle/0005_*.sql`, produced by `drizzle-kit generate`,
not hand-written.

### `app/routes/_app.releases.tsx`

The loader partitions rows and returns `{ rows, hiddenCount }`. Filtering happens in the
loader rather than in SQL because the page needs the hidden count to render the toggle — a SQL
`WHERE` would mean either two queries or a window function for no gain — and the result set is
small and unpaginated. This also keeps `listReleases` doing one job.

The toggle is a plain link, matching the app's existing server-rendered filtering: default
hides known-non-English rows and shows `N non-English hidden — show all`; `?lang=all` reveals
them, each with its language code in the existing `Badge` beside the state badge, and flips
the link to `hide`. When `hiddenCount` is 0, the control renders nothing.

### `scripts/backfill-release-language.ts` (new)

Follows the existing `scripts/hash-password.ts` precedent for one-off scripts. Walks `release`
rows with `language IS NULL`, re-resolves from the stored `raw_data` payload — which already
carries the ISBNs, verified on the German row — and writes the column. `raw_data` is itself
nullable, so rows without a payload are skipped and left null. Without it the feature
appears broken on the existing 23 rows, since nothing revisits them (`checkFollow`'s insert is
`onConflictDoNothing`). Updates only the `language` column on `release`, though `getDb()` also
runs `restampSeriesMediaTypes` and `mergeDuplicateSeries` as a side effect of opening the
database, as it does for any script or request. The script itself is safe to re-run.

## Testing

Following this repo's file-per-module test convention.

- `tests/language.test.ts` — the bulk, pure and offline: the four real foreign ISBNs from the
  corpus; 978-0/978-1/979-8 staying English; mixed-ISBN works staying English; empty-ISBN and
  unlisted-group inputs resolving to `null`; MARC normalization (`eng`→`en`);
  `pickLanguage(["ita","eng"])` resolving to English; and declared-language-beats-ISBN
  precedence.
- `tests/openlibrary.test.ts`, `tests/googlebooks.test.ts` — language parsed from each
  provider's real response shape; absent language yields `undefined`.
- `tests/releases.test.ts` — a German-ISBN candidate is **inserted with a language, not
  dropped**. This is the regression guard on the recall promise.
- `tests/routes.releases.test.ts` — foreign row hidden by default, visible under `?lang=all`,
  `hiddenCount` correct.
- Real-corpus acceptance pass against a throwaway copy of `data/app.db` (copied, tested,
  deleted — never the original), confirming the German row resolves to `de` and nothing
  legitimate is flagged.

## Out of scope

- Box-set noise (`"3 Books Set"`, `"Books 1-6"`, `"Vol. 1"`) seen in the dismissed rows.
  `collectionRe` in `releases.server.ts` does not match these. Separate backlog line.
- Any change to `isSeriesEntry`'s existing filters.
- Per-user or configurable preferred language. English is hardcoded as the preferred language,
  matching the single-user shape of the app today.
