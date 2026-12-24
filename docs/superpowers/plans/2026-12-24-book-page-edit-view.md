# Book page, part 2: Edit view — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (chosen: native, in one session). Steps use checkbox syntax.

**Goal:** One Edit switch turns the reading page's own text into fields that save by themselves, and the old edit sections go.

**Architecture:** One server module owns every field save and returns the fields that would undo it. The route's
`clientAction` publishes each result to a small client store, and a toast in the app frame shows it, so a save is
reported even after leaving the page. Edit is remembered in a 30-minute cookie, so the server renders the right view.

**Tech Stack:** React Router 8, drizzle/better-sqlite3, Tailwind, Vitest, Playwright. No new dependency, no migration.

**Spec:** docs/superpowers/specs/2026-12-24-book-page-editing-design.md (part 2 of its order of work)

## Global Constraints

- Every field reads and saves without JavaScript (a Save button inside `<noscript>`).
- A field saves on leaving it, only if changed. Enter saves a one-line field; Esc restores.
- A failure stays beside its field with what was typed.
- Pages, ISBN, format, tagline, tags and the Hardcover match stay read-only until part 3; contents until part 4.
- The rules for unpublished books and release alerts do not change.

## Review Focus

- A lookup replaces the plot while its box has focus and is untouched: leaving must not save the old plot as the user's → Task 3.
- A save fails after the user has moved to another page: they must be told, with a way to retry → Task 3.
- Undo of a plot that came from Hardcover must not turn it into the user's own → Task 1.
- Undo of adding a brand-new series or creator must not leave an empty one behind, nor delete one in use → Task 1.
- Pressing E inside a field types an e → Task 4.

### Task 1: Field saves — `app/lib/book-edits.server.ts`, `app/lib/book-edits.ts`, `tests/book-edits.test.ts`

- Produces: `EditResult = { ok: true; saved: string; undo?: Record<string, string> } | { error: string }`;
  `EDIT_INTENTS: ReadonlySet<string>`; `editBook(db: Db, workId: number, form: FormData): EditResult`.
- Intents: `set_title`, `set_type`, `set_published` (`published` text and/or `unpublished` 1/0), `set_collection` (1, 0, or empty for
  Hardcover's answer), `set_plot`, `add_creator`, `remove_creator`, `set_creator_role`, `add_to_series` (`name` or `seriesId`),
  `set_series_membership` (`position` and/or `kind`), `remove_from_series`.
- `calendarDate(raw): { year, month?, day? } | null` moves out of `parseReadDate` in `app/lib/read-date.ts`.
- [ ] Failing tests per intent, each also posting its `undo` back and comparing with the start. Implement, pass, commit.

### Task 2: The switch — `app/lib/edit-mode.server.ts`, the works loader

- Produces: `editMode(request): { editing: boolean; setCookie?: string; done: boolean }`. `?edit=1` or the cookie turns it on and renews
  30 minutes; `?edit=0` clears it and redirects to the clean address.
- [ ] Failing tests, implement, pass, commit.

### Task 3: Fields and the toast — `app/components/EditFields.tsx`, `SaveToast.tsx`, `app/lib/save-notice.ts`

- Produces: `TextField`, `PickField`, `CheckField`, `RemoveButton`; `publishNotice`, `clearNotice`, `useNotice`, `setEditor`.
- A failure shows in the toast, with Try again, only when its field is no longer on screen.

### Task 4: The Edit view — the works route, `EditNames.tsx`, `BookPlot.tsx`, `BookFacts.tsx`, Tidy up links

- Edit/Done link and E; creators and series as separate labelled rows of tokens; gaps marked on the empty field itself.
- Tidy up links to `?edit=1#field-…`, and the page puts the cursor there.
- `edit_work`, `reset_collection` and the `creatorQ`/`seriesQ` filters go, with their tests moved to the new intents.

### Task 5: Check and ship

- [ ] Browser tests; typecheck, unit and browser runs one after another; a look on a copy at laptop and phone width; ROADMAP, push, PR.
