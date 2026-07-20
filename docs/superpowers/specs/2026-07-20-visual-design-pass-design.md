# Visual Design Pass (Round 1) — Design Spec

**Date:** 2026-07-20
**Status:** Approved design, pre-implementation
**Parent context:** Core functionality (Phase 1–3 + series-management slice) has reached critical mass; the app has never had a visual design pass — every route is unstyled semantic HTML riding on an already-configured but unused Tailwind v4 setup (`app/app.css`, Inter font).

## Problem

The app works but looks like a wireframe: the nav is bare `<Link>`s separated by literal spaces, every table/form/button is unstyled, and there's no visual identity. With the functional surface area now large enough (library, series, follows, releases, add, import), it's worth investing a round in a real design system before adding more pages on top of the current blank-HTML pattern.

## Scope

Round 1 establishes the platform: design tokens, a small shared component layer, and applies both across every existing route in one pass. Round 2 (separate, later, user-feedback-driven) is fine-tuning and additional polish — not planned in this spec.

Explicitly out of scope for round 1: a light/dark toggle UI (system-preference dark mode already works via `prefers-color-scheme` and stays as-is), a card-grid alternate library view, per-media-type accent colors, custom empty-state illustrations, enter/exit animation choreography, and any new provider integration to backfill missing movie/TV/podcast cover art.

## Decisions (from design interview)

| Topic | Decision |
|---|---|
| Visual personality | Bold/playful (Letterboxd-ish) — saturated accent, rounded shapes, cover-art where available. Rejected: "clean utility" (Linear/Notion-style neutral) and "editorial/bookish" (serif, whitespace-heavy). |
| Library/Series list layout | Keep the existing sortable/searchable table (per the original app spec's requirement); add cover thumbnails and richer row styling rather than replacing it with a card grid. Sort/search stay fully functional through the existing loader query-param pattern. |
| Color for media types | One bold accent color for actions/links/active-state; media types (book/movie/tv/podcast) are distinguished by icon, not by separate colors. Reading-status (want_to_read/in_progress/read/abandoned) gets its own small semantic color set — a different dimension from the accent. |
| Icons | Add `lucide-react` (new dependency) rather than hand-writing inline SVGs — consistent style out of the box, tree-shakeable. |
| Component architecture | Small shared component layer in `app/components/` (`Button`, `Badge`, `Card`, `PageHeader`, `EmptyState`, `AppShell`/`Nav`, `Input`, `Select`), each a thin Tailwind wrapper over real semantic HTML. One new tiny dependency, `clsx`, for conditional classNames. Rejected: no abstraction (heavy class-string duplication across ~10 route files, painful for round 2) and a full token/variant system like tailwind-variants or shadcn-generated components (overkill for a ~10-page personal app). |

## Design tokens

- **Color:** one saturated accent (amber/orange, `#F5610C`-ish) drives links, primary buttons, active nav state, and focus rings. Neutrals stay on Tailwind's gray scale (matches the existing `dark:bg-gray-950`). Status badges use a separate small semantic set (slate = want_to_read, blue = in_progress, green = read, muted red = abandoned).
- **Typography:** keep Inter. Page titles/section headers bold/heavy (700–800); body and table text regular/medium. Headings get `text-wrap: balance`, body text `text-wrap: pretty`. Root layout gets `-webkit-font-smoothing: antialiased`.
- **Radius:** generous rounding (`rounded-xl` cards, `rounded-lg` buttons/inputs, `rounded-full` badges), always concentric — a card's radius accounts for its padding relative to any nested button/badge's own radius, never the same radius reused at both levels.
- **Shadows:** layered soft `box-shadow` instead of hard 1px borders on cards and the nav bar, so surfaces read as lifted rather than boxed-in.
- **Interaction details:** cover thumbnails get a subtle 1px outline (`rgba(0,0,0,.1)` light / `rgba(255,255,255,.1)` dark — never a tinted neutral); buttons get `active:scale-[0.96]` with `transition-transform` (never `transition: all`); all interactive controls keep a 40×40px minimum hit area even when visually smaller; counts/ratings use `tabular-nums`. No animation library added — motion in round 1 is limited to CSS-transition hover/press states only.

## Component primitives (`app/components/`)

Each wraps real semantic HTML (`<button>`, `<input name=...>`, `<table>`, etc.) so existing route `name` attributes, text content, and status codes — what unit/e2e tests assert on — are unchanged:

- `Button` — primary/secondary/danger variants.
- `Badge` — status-pill variant (want_to_read/in_progress/read/abandoned) and a plain variant for counts.
- `Card` — used for dashboard widgets, detail pages, login.
- `PageHeader` — title + optional action slot (e.g., a button on the right).
- `EmptyState` — icon + message, replaces bare strings like "No matches." / "No series found."
- `AppShell` / `Nav` — replaces the bare `<nav>` with a real header bar: icon + label per link, active-route highlighting in the accent color, release count rendered as a `Badge` instead of `(N)` in link text.
- `Input`, `Select` — wrap the raw `<input>`/`<select>` already present in every route's forms.

## Icons (`lucide-react`)

Media type → icon: book (`BookOpen`), movie (`Clapperboard`), tv (`Tv`), podcast (`Mic`). Nav: `Library` (book-open), `Series` (layers), `Add` (plus), `Import` (upload), `Follows` (star), `Releases` (bell). Sort links get a small up/down chevron indicating current sort direction.

## Page-by-page application

- **Nav/shell** — see `AppShell`/`Nav` above; applies to `app/routes/_app.tsx`, wraps every authenticated route.
- **Library (`/`, `app/routes/_app._index.tsx`)** — `PageHeader`; search form rebuilt with `Input`/`Select`/`Button`; table gains a small cover-thumbnail column; status becomes a `Badge`; sort links get chevron indicators. Dashboard widgets (Next up, New releases, Suggested follows, Want to read) become `Card`s. **Data change:** `searchLibrary` (`app/lib/search.server.ts`) needs to join `edition` and select `coverUrl` — it doesn't today.
- **Series list (`/series`)** — same table treatment as Library, but rows show a media-type icon instead of a thumbnail (a series is a collection, not one visual object — picking "the" cover would be arbitrary).
- **Series detail (`/series/:id`) and work detail (`/works/:id`)** — do get real cover art, per-work, via the existing edition data these loaders are already close to fetching. Styled as `Card`s.
- **Add (`/add`)** — provider search candidates already carry `coverUrl` from Google Books/Open Library (`app/providers/types.ts`), so results render as thumbnail rows with no data-layer change needed.
- **Import (`/import`) and import-batch (`/import/:batchId`)** — staging/review tables get the same `Button`/`Badge`/table styling as Library; no thumbnails (raw staged JSONL, not yet resolved to editions).
- **Follows (`/follows`)** — list treatment with `Badge` for follow status (active/paused/dropped) and `Button` for actions.
- **Releases (`/releases`)** — inbox treatment with `Badge` for new/seen state and `Button` for add/dismiss actions. No thumbnails for round 1 — releases are candidate items without a reliably available cover.
- **Login (`/login`)** — centered `Card` with `Input`/`Button`; behavior unchanged.
- **Error boundary (`app/root.tsx`)** — restyled as a `Card`, same content.

## Testing

- **Unit:** `searchLibrary`'s new `coverUrl` field is present and correct (joins the work's edition) — extend `tests/search.test.ts` (or equivalent). No other loader/action behavior changes, so no other unit test changes expected.
- **Routes/E2E:** existing tests assert on `name` attributes, button text, status codes, and redirect targets — none of that changes, so the existing suite should pass unmodified. Any test that breaks indicates an accidental behavior change (a bug in this pass, not an expected update), except the `coverUrl` addition above.
- **Manual:** walk every route in a browser (light and dark, since both remain supported via `prefers-color-scheme`) before calling round 1 done — component tests and typecheck verify correctness, not that the design actually reads as intended.

## Acceptance

Full suite green (`npx vitest run`, `npm run typecheck`, `npm run e2e`) with no unexpected test changes beyond the `searchLibrary` coverUrl addition. Every route in the nav renders through the new `AppShell`/component primitives — no route still has bare unstyled HTML. Manual browser walkthrough of all pages in both light and dark mode confirms: consistent nav, consistent button/badge/card styling, cover art appears on Library/Add/series-detail/work-detail where data supports it, and no layout breakage on a phone-width viewport (the app's own non-functional requirement is laptop-or-phone availability).
