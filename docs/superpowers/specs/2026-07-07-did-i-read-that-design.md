# did-I-read-that — Design Spec

**Date:** 2026-07-07
**Status:** Approved design, pre-implementation

## Problem

The owner reads long-running book series (and consumes TV, movie, and podcast series) but loses track of where they left off. When a new book in a series comes out, they can't remember whether they were reading that series, which entry they read last, or whether they'd already dropped it. Discovery of new releases is accidental rather than proactive.

## Goals

1. **Answer "where did I leave off?" in seconds** — search personal consumption history by title, series, or creator and see exactly which entries were read.
2. **Surface new releases proactively** — for followed series and creators, find unread/new/upcoming entries, first on demand and eventually automatically.
3. **Make data entry nearly free** — bulk import (library history), search-based add, barcode scan, and eventually photo/vision capture.
4. **Support notes, ratings, and rediscovery** — search past consumption by theme or creator to decide what to read next.
5. **Own the data** — private data, public code; trivial backup and full export; self-hostable by others.

## Non-Goals

- Multi-user instances (each deployment serves one person; friends run their own).
- Social features (sharing lists, reviews, activity feeds).
- Offline-first/local-first sync — the app is a server-rendered web app; phone access is via browser/PWA.
- Being a general library catalog — the catalog exists only to serve personal tracking.

## Decisions (from requirements interview)

| Topic | Decision |
|---|---|
| Deployment | Self-hosted single-user web app; portable — Docker, no host-specific assumptions |
| Stack | TypeScript full-stack (Remix), SQLite + Drizzle ORM, in-process scheduler |
| Media scope | Schema supports book/movie/tv/podcast from day one; features target books first |
| Series metadata | Free APIs (OpenLibrary, Google Books) first; dedicated services (Hardcover) and/or LLM enrichment added later in response to observed quality problems |
| Photo capture | Barcode scan early (no AI); cover/bookshelf vision capture in a later phase |
| SJPL import semantics | Borrowed = read; dedupe on import; bulk-correct in review UI |
| Notifications | In-app first; email digest in the final (automation) phase |
| Auth | Single shared password → session cookie; passkeys nice-to-have |
| Extra requirements | Follow creators (not just series); rich status model incl. abandoned; JSON/CSV export; work/edition distinction |
| Import sources | SJPL + manual/barcode only for now; importer design stays generic |
| Phase priority | Vision capture and non-book media rank above background automation |

## Architecture

One TypeScript monolith in one Docker container; one SQLite file on one mounted volume.

- **Framework:** Remix (react-router v7). Server-rendered React, installable as a PWA. Loaders/actions are the API; no separate API service.
- **Database:** SQLite via Drizzle ORM; migrations committed to the repo. FTS5 virtual table provides full-text search over work titles, creator names, series names, and user notes.
- **Jobs:** In-process `node-cron` behind a small `Scheduler` interface. Long-running work (imports, release checks) executes as tracked `job_run` rows so the UI can show progress and history. Every scheduled job also has a manual "Run now" trigger. Scheduled checks are idempotent and catch up on next run if the instance was down.
- **Providers:** All external metadata access implements a `MetadataProvider` interface:
  - `searchWorks(query)` — title/author search
  - `lookupByIsbn(isbn)`
  - `getSeries(externalId)` — series membership and ordering
  - `getCreatorWorks(externalId)` — a creator's bibliography/filmography
  Phase 1 ships OpenLibrary and Google Books providers. Hardcover, LLM-enrichment, TMDB, TVmaze, and PodcastIndex providers slot in later without app-code changes. Provider responses are cached in SQLite with per-provider TTLs; calls are rate-limited.
- **Auth:** Single password (bcrypt hash supplied via env var) creates a session cookie; all routes gated. Passkey support is a nice-to-have, not scheduled.
- **Existing assets:** `scripts/parse_sjpl_export.py` is kept as-is; the app imports its JSONL output. The 868-record `data/sjpl_borrowing_history.jsonl` is the Phase 1 seed corpus (gitignored).

**Repo layout:** `app/` (routes + UI), `app/lib/` (domain logic: catalog, entity resolution, release-check), `app/providers/` (metadata providers), `scripts/` (existing Python), `data/` (gitignored; dev SQLite lives here), `docs/`, `Dockerfile`, `docker-compose.yml`.

## Data Model

### Catalog (what exists in the world)

- **`work`** — abstract creative work: title, media type (`book | movie | tv | podcast`), first-publication year, description, subject tags. One row per work regardless of formats.
- **`edition`** — concrete manifestation of a work: ISBN(s), format (`print | ebook | audiobook | other`), publisher, publication date, cover URL. Prevents the library hardcover and the audiobook from becoming duplicate history entries.
- **`creator`** — author/director/host. **`work_creator`** join carries a role.
- **`series`** — named series. **`series_work`** join carries position (REAL, to allow 4.5 novellas; NULL = unknown position).
- **`external_id`** — polymorphic map from work/edition/creator/series to provider identifiers (OpenLibrary key, Google Books volume ID, ISBN, later TMDB ID, …). Enables provider swaps without schema change.

### Personal state

- **`library_entry`** — one row per work the user has a relationship with: status (`want_to_read | in_progress | read | abandoned`), rating, notes, timestamps. Status is derived from events but user-overridable (override wins until a newer event arrives).
- **`consumption_event`** — each borrow/read/re-read: dates, source (`sjpl | manual | barcode | vision`), optional edition reference, raw source payload preserved for re-processing.
- **`follow`** — a followed series **or** creator: status (`active | paused | dropped`). `dropped` excludes the target from release checks. Creator follows catch standalones and new-series starts.

### Machinery

- **`release`** — candidate new/upcoming work found by a release check: provider evidence, expected/actual publication date, lifecycle `new → seen → added | dismissed`. Lifecycle guarantees an alert never repeats.
- **`import_batch`** / **`import_item`** — import staging: per-item raw record, match decision (matched work/edition, confidence, method), dedupe outcome, resolution status (`auto | needs_review | resolved | unresolved`). Items are individually retryable.
- **`provider_cache`** — cached provider responses with TTL.
- **`job_run`** — execution history for scheduled/manual jobs: type, status, counts, log excerpt.

### Search

FTS5 index over: work titles (incl. alternate titles), creator names, series names, `library_entry.notes`. Rebuilt incrementally via triggers.

## Key Flows

### SJPL import
1. Upload/point at JSONL → create `import_batch` + `import_item` per record (raw preserved).
2. Per item: normalize title/author, strip catalog cruft; attempt resolution — ISBN hit against providers, else exact title+author match. Strong signal → auto-create/link work + edition + `read` library entry + consumption event. Weak/no signal → `needs_review`.
3. Dedupe within batch and against existing library (by external ID, then normalized title+author).
4. Review UI: approve/fix matches, merge duplicates, mark "never actually read", bulk actions. Every automated decision is recorded on the item — auditable and reversible.
5. Import never hard-fails on provider errors; affected items become `unresolved` and are retryable.

### Search ("where did I leave off?")
Search box → FTS across catalog + notes → results grouped by series where applicable → series detail shows ordered entries with read/unread/in-progress markers and last-read date.

### Release check (Phase 2 on-demand; Phase 6 scheduled)
For each `active` follow: fetch series/creator works from providers → diff against known works + existing `release` rows → new candidates become `release` rows in the inbox. Runs as a `job_run`; triggered by button, by staleness-on-open (>7 days), or (Phase 6) by weekly cron.

### Barcode add
Phone camera → ZXing-JS in-browser ISBN decode → `lookupByIsbn` across providers → confirm screen (which edition/format, status) → add.

## Phases

### Phase 1 — "Where did I leave off?" (core loop)
- Scaffold: Remix app, Drizzle schema + migrations, password auth, Docker + compose, CI (GitHub Actions).
- OpenLibrary + Google Books providers with cache + rate limiting.
- SJPL import pipeline + review UI (per flow above), seeded with the real 868-record export.
- Searchable/sortable/filterable library table (title, series, creator, type, status); FTS search; series and work detail pages.
- Manual add via provider search; edit status/rating/notes.
- JSON + CSV export.

**Acceptance:** From "book X is out" to knowing whether/where you left off in that series in under 10 seconds. Real SJPL corpus imported with a majority of items auto-resolved; remainder reviewable in bulk.

### Phase 2 — "What's new?" (proactive, on-demand)
- Follows for series and creators; auto-suggested follows from history (e.g., read ≥2 entries of a series and not dropped).
- On-demand release check (button + staleness check on open) → release inbox (`new → seen → added/dismissed`).
- Want-to-read list; dashboard widgets: next-up per active series, upcoming releases, suggestions.
- Barcode scanning add-flow (PWA camera).

**Acceptance:** Opening the app after a while surfaces genuinely new entries in followed series without manual searching.

### Phase 3 — Data quality & enrichment (as-needed; may be pulled forward)
- Triggered by observed quality problems, not scheduled ambition.
- Hardcover provider and/or LLM-enrichment provider (Claude + web search) for series resolution, ordering, and release detection; per-provider confidence scores; provider result arbitration.
- Admin tools: repair series membership/order, merge works/creators, re-run resolution on demand.

**Acceptance:** The specific quality problems that triggered the phase are demonstrably fixed on the real corpus.

### Phase 4 — Vision capture
- Cover-photo recognition: photo → vision model → candidate works → confirm/add.
- Bookshelf scan: photo of a shelf → vision model extracts spines → batch candidate list → bulk confirm/add (reuses import review UI).
- Vision provider behind an interface (Claude vision first); API key via env var; feature hidden when unconfigured.

**Acceptance:** A photo of a full shelf yields a mostly-correct batch add list in one pass.

### Phase 5 — Beyond books
- TMDB (movies/TV), TVmaze (episode-level TV), PodcastIndex providers.
- Release checks for TV seasons/episodes and podcast series; type-appropriate detail pages (season/episode progress).
- Optional importers (e.g., Netflix viewing-history CSV) using the generic import pipeline.

**Acceptance:** A TV series can be tracked and release-checked with the same fidelity as a book series.

### Phase 6 — Background automation & sharing the project
- Weekly scheduled release check via `Scheduler`; job history UI.
- Email digest of new releases (SMTP/Resend via env config); in-app notification badge.
- Self-hosting documentation: setup guide, backup guide (file copy + optional Litestream), configuration reference — good enough for a stranger to deploy.

**Acceptance:** A new release in a followed series produces an email within a week with zero interaction; a friend can self-host from docs alone.

## Cross-Cutting Concerns

**External API resilience.** Providers are cached, rate-limited, and failure-isolated: lookups degrade to `unresolved`/`needs_review` states rather than failing operations. Entity resolution is conservative — auto-match only on ISBN or exact title+author; guesses go to review.

**Backup & portability.** Entire state = one SQLite file; backup is a file copy, restore is putting it back. JSON/CSV export is independent of backup. No host-specific assumptions anywhere; `docker compose up` is the only required incantation.

**Security & privacy.** All routes behind the session cookie. No telemetry. Provider calls carry only titles/ISBNs/creator names — never notes or ratings. Secrets via env vars; `.env` gitignored; repo contains zero personal data (`data/` gitignored).

**Testing.** Vitest unit tests for domain logic (normalization, entity resolution, dedupe, series ordering, release diffing) using sanitized fixtures derived from the real SJPL export. Provider tests run against recorded HTTP fixtures, never live APIs. Playwright end-to-end tests for: import → review → search; add via search; release check → inbox. CI on GitHub Actions.

## Future Ideas (explicitly unscheduled)

- Passkey auth; multi-user instances; Libby/Goodreads/Amazon importers; RSS feed of releases; web push notifications; recommendation engine beyond "next in series".
