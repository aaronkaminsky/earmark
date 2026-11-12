# Hardcover series 2b, slice 2-1: a calmer series page, and collections that hold what you read

This builds on 2b slice 1a (the grouped page, `2026-11-05-hardcover-series-2b-design.md`, PR #73) and slice 1b (collection contents, `2026-11-08-hardcover-series-2b-slice-1b-design.md`, PR #74). The 2b design's slice 2 was split in two at the user's request (2026-11-11):

- **2-1 (this document): layout and collections.**
- **2-2 (next, its own design): acting in bulk.** It covers status changes from the row menu, "mark read up to here", "Add all missing as…" per group, and quick links (Hardcover, Wikipedia, a "reading order" web search). The 2b design already decided their behaviour. 2-1 leaves room for them in the row menu and the group heading, but doesn't build them.

## Why

On 2026-11-11 the user hand-corrected the Dresden Files on the grouped page. Nothing blocked them, but the page made them scroll around and lose their place. Their words: "a lot of scrolling around and having to go back to the series I was working on, instead of keeping in one place to see the relevant information and get back to it quickly."

What got in the way:

1. **Two titles per row.** Every row shows Hardcover's title and the library's title, even when they're the same.
2. **Wide, tall rows.** Each row carries its own set of buttons (position Set, Remove from series, Link, Add + status, Dismiss, Use N, Contents…). That spreads rows apart and makes nested stories look disconnected from their collection.
3. **Dismissed rows still in the list.** *Blood Lite* sits in the list as "dismissed".
4. **Rarely used controls take the page.** Follow/archive, Find missing books, Rename, Undo merge, Delete series, Hardcover matching, "Add a book to this series" and "Merge this series into another" are all always shown.
5. **A collection can't hold a story Hardcover doesn't list.** "Something Borrowed" is in *Side Jobs*. It is in neither the visible nor the hidden entries of Hardcover's Dresden list (checked in the cached list, 2026-11-11), so there is nothing to tick.
6. **No way to keep a story only inside its collection.** *Backup* and *Love Hurts* had been added as books of their own and were also ticked in *Side Jobs*. They kept their own rows, tagged "also in Side Jobs", and the only way out was a script that deleted them (`scripts/fix-dresden-2026-11.ts`).
7. **A collection can't be folded.** Side Jobs' stories always show, which makes the page long.
8. **Nothing comes back from the hidden list.** The user's case: "a real book that just doesn't have a lot of data or readers in Hardcover, but I choose to treat it like a book in the library and in the series."

**Success** means the user can make these corrections without leaving the series page or losing their place.

## What the user decided (2026-11-11)

These were seen in a mockup (`.superpowers/brainstorm/…/dresden-declutter.html`). The user said "the menu structure looks good", with the two additions noted below.

**Rows**
- **One row** shows its number, **one title**, the status (badge, "— missing", "✓ in *Side Jobs*"), tags, and a **⋯ menu**.
- **The title links to the book page** when a library work backs the row. That's `/works/:id`, as today; the user asked for this explicitly.
- When the library title differs from Hardcover's, the library title shows as a small grey note after the Hardcover title.
- **Every per-row action moves into the ⋯ menu.** Today's actions are Set position, Remove from series, Link, Use N, Same as…, Add as <status>, Dismiss, and Contents…. Rows have no buttons outside the menu.

**Collections**
- **A collection's stories hang under it on a left rule**, shown by default.
- **The collection row has a toggle**, "▾ N stories" / "▸ N stories", that folds them down to the collection's title. This changes the 2026-11-08 "always shown, not folded away" rule only by adding the fold. Shown is still the default.
- **The user can type in a story** a collection holds that Hardcover's list doesn't have. It's listed under the collection, and **it counts toward the group's tally** (the user's answer).
- **"Keep only in <collection>…"** is a menu action on a story the user owns as its own book that is also ticked in a collection. It removes the separate book, and the story then shows nested under the collection.

**Folded lists, with put-back**
- **Dismissed rows** fold into "Show N dismissed". Each one has a control to put it back (the user asked for this).
- **Hidden entries** keep "Show N hidden" with their reasons, and each gets a control to put it back (the user asked for this). Put-back is stored and survives Hardcover refreshes (the user's answer). The details are under "Putting back a hidden entry" below.

**Manage series**
- One **"Manage series"** disclosure, closed by default, holds:
  - Follow / Archive / Resume watching;
  - Find missing books;
  - Rename;
  - Undo merge;
  - Delete series;
  - the Hardcover match controls (Unlink, Use a different series…, Match now, Load comparison);
  - the Volumes/Issues switch;
  - "Add a book to this series";
  - "Merge this series into another".

## Rows in detail

### The title cell

- **Owned, assumed, duplicate:** Hardcover's title, linked to the work.
  - A duplicate has several works. Its title links to the first, and the others are listed in the menu as "Open <title>".
  - If the work's title differs from the member's title (compared case-insensitively, after trimming), "· <work title>" follows in small grey text.
  - Assumed rows keep their "matched by isbn/title/position" note in that grey text, and their ⚠.
- **Contained:** the story's title, unlinked, then "✓ in <collection>" with the collection's status badge. In the main group (not nested), "<collection>" links to the collection's work.
- **Missing:** the title, unlinked, and "— missing".
- **Typed-in story:** the typed title, unlinked, then "· not in Hardcover's list".

The builder's call: a Hardcover link on missing rows is **left out**. Series members carry no book slug, and adding one changes the cached query. It can come with 2-2's quick links.

### The ⋯ menu

The menu opens on click and closes on Escape or a click outside. Menu items that need input open a small inline form inside the menu, so the row doesn't grow until it is used. The menu must work by keyboard. A `<details>`/`<summary>` with an absolutely positioned panel is fine.

| Row kind | Menu items |
|---|---|
| owned | Use N (only when the position differs), Set position…, Contents… (only where `contentsWork` gives a work), Keep only in <collection>… (only when tagged "also in"), Remove from series |
| assumed | Link (not on a rescued row), Set position…, Contents… (as above), Keep only in <collection>…, Remove from series |
| duplicate | for each copy: Open <title>, Set position…, Remove from series; plus the existing "merging comes in the next update" note |
| missing | Add as want to read / in progress / read, Dismiss (followed series only) |
| contained, nested | none in 2-1 (2-2 may add items); show no ⋯ |
| typed-in story | Remove from <collection> |

Every action posts the same intents with the same fields as today; only where the controls sit changes. `preventScrollReset` stays on every form.

**Contents…** opens the existing checklist. The menu is too small to hold it, so the checklist opens as a panel directly under the row, across the full width of the table. That's a full-width `<tr>` after the row, or the equivalent.

### Spacing

Rows drop from `py-2` to about `py-1`. The table loses its "Hardcover / Your library" column headings, since one title column replaces them. It keeps a narrow "#" column, the title, a status column, and the menu column. Nested rows sit inside a left rule, e.g. `border-l-2` in the orange accent with left padding, in place of today's `pl-6` indent.

### Folding a collection

A collection row that has nested rows (contained or typed-in) shows "▾ N stories". Clicking it hides those rows and flips the toggle to "▸ N stories". The state lives in the browser and isn't stored. It must survive the revalidation after an action on the same page, so it can't be reset by a remount. Keyed React state, or an uncontrolled element whose key doesn't change, both work. Folding changes nothing in the tallies or next up.

## Typed-in stories

**Stored** in a new table: `collection_story(id integer pk, collection_work_id → work.id ON DELETE CASCADE, series_id → series.id ON DELETE CASCADE, title text not null, position real null, created_at)`.

It's scoped to a series, unlike `collection_content`, because the story counts toward that series' tally. Work merge (`mergeWorks`) moves the rows to the target work; series merge moves them to the target series.

**Added** from the Contents… checklist:
- Below the ticks there's a section, "Stories not in Hardcover's list".
- It lists the typed stories already saved, each with a remove checkbox.
- It has one empty row with a title and an optional number to add another.
- "Save contents" saves ticks, removals and the new story in one go.
- The title is trimmed. A blank title adds nothing. A title that matches (case-insensitively) a typed story already saved for this collection and series is not added twice.
- **Removed** from the checklist, or from the row's menu ("Remove from <collection>").

**Shown** as a nested row under its collection, only while the collection is a claimed work in the comparison. That's the same condition as ticked stories.
- It shows its number, or "—" when it has none.
- It's ordered among the collection's nested rows by number, then title. Unnumbered rows come last.
- The page never offers to add it as a book, and the release check never sees it.

**Counted** in the collection's group, like a contained row:
- It is done when the collection's work is done (read / abandoned / excluded).
- It adds one to the group's total, and one to read when done.
- It is never named by next up; what the user would get is the collection.
- Like nested contained rows, it can only sit outside the main group, because Contents… is only offered outside it.

With Something Borrowed typed into Side Jobs (read), Dresden's stories group goes from its current n/m to n+1/m+1.

**Representation**, as the builder's call: a new comparison row kind such as `{ kind: "typed"; story; collection }`, or a contained row with a synthetic member id like `typed:<id>`. Whichever is chosen, code that assumes every row's member is a Hardcover book must skip these rows. That code includes the checklist's candidate list, pairing, the release check, and the `pairable` list for "Same as…".

## Keep only in <collection>…

It's offered on an owned or assumed row tagged "also in <collection>", meaning a work the user owns on its own that is also ticked in that collection. If more than one collection holds it, there's one item per collection; the outcome is the same either way.

**The flow:**
1. Choosing it opens a confirm inline in the menu: "Remove <title> as a separate book? It will stay listed under <collection>."
2. If the work counts as done (read / abandoned / excluded) and the collection doesn't, the confirm also warns, e.g. "Love Hurts will show as want to read, like Side Jobs." The user can go ahead or cancel. **Warn only** is the user's answer (2026-11-11): the collection's status is never changed, and the action is never blocked.
3. If the work has read history, the confirm also needs the same "this book has read history" checkbox that the work page's **Remove from library…** asks for, and the server checks it, as it does there.
4. On confirm, the server checks that the work is in this series. It checks that the work's member (by `linkedBookId`, or by the claim the comparison made) is ticked in a collection that is itself a work in this series. Then it calls the existing `deleteWork`.
5. The page reloads. The member is now unclaimed and ticked, so it becomes a nested contained row under the collection.

It's a new intent, e.g. `keep_in_collection`, with fields `workId` and `confirmHistory`. Errors show on the page the way `compareError` does today.

## Putting back

### A dismissed entry

The dismissed rows move out of the groups into a "Show N dismissed" disclosure after the groups, next to "Show N hidden". Each lists its number, title and group name, with **Put back**.

Put back sets the release row's state from `dismissed` to `seen`. The book is a missing row again and appears in the inbox. It's a new intent, `compare_undismiss`, with field `bookId`. It's allowed only on a followed series, and only for a member of this list with a dismissed release.

**Counting is unchanged.** `tally` already leaves dismissed rows out of read/total, and they are never next up. Only where they are listed moves.

### A hidden entry

"Show N hidden" lists each entry's title and reason, with **Put back** (all reasons, the builder's call).

- **Stored** in a new table: `series_member_shown(series_id → series.id ON DELETE CASCADE, hardcover_book_id text, created_at, primary key (series_id, hardcover_book_id))`. Series merge moves the rows to the target, ignoring duplicates.
- **Applied in `groupSeries`**, which gains a `shown: ReadonlySet<string>` of Hardcover book ids:
  - A shown entry is **exempt from every hide rule**: placeholder, box set, adaptation, few readers, duplicate, and other edition.
  - Otherwise it flows through the remaining rules, so it lands where its data says. A story-numbered entry goes to stories, an entry sharing another series with survivors goes to that spinoff, and the rest go to Other.
  - At a whole main number, the representative choice is unchanged. A shown entry that loses there goes to **Other**, tagged `#N`, rather than being hidden as another edition.
  - The set is passed through `listGrouping` / `listMembers` options. The release check passes it too, so a put-back book is offered as a release like any other missing member.
- **Survives refreshes.** The stored id is reapplied to every fresh Hardcover list.
  - If the entry later passes the rules on its own, the put-back has no visible effect.
  - If Hardcover drops or replaces the entry, the id matches nothing and is ignored. A library work the user added from it then shows in "Not in Hardcover's list", where the existing "Same as…" control links it to the replacement. That is the user's "allow link depending on the starting state".
- **Undo:** a put-back row's menu gets **Hide again**, which deletes the stored row. This is the builder's call; without it a mistaken put-back can't be undone.
- **New intents:** `compare_show` and `compare_unshow`, each with field `bookId`. `compare_show` is allowed only for a member in this series' hidden list.

Rescued rows, meaning hidden members that the user owns and that 1a moved into Other, are unchanged. They're already visible, so they need no put-back.

## Manage series

The "Manage series" disclosure sits under the page header, above the comparison.

- It is **closed by default**.
- It **opens on its own** when one of its sections has something to show:
  - an `addAuthor` or `mergeQ` search parameter is present (those forms submit by GET and reload the page);
  - there's a pending undo, a `hardcoverError`, a `findError`, or a "Now watching" message.
- **Stays outside the panel:**
  - the header: series name, author, follow state shown as text, and the Hardcover series name (linked when it has a slug);
  - the comparison summary and next up;
  - the groups;
  - the "Not in Hardcover's list" and "In Hardcover's list, not a numbered entry" lists;
  - the Find-missing candidates list when it has entries, because that's work in progress;
  - every error message.
- **On an unmatched series** (no comparison), the same panel is used, and the old flat list of works stays as it is.

## Settled after the builder check

- **Keep only removes the claim.** `deleteWork` deletes the work's `external_id` rows, so nothing links the member any more. The tick in `collection_content` is keyed by the collection's work, so it survives. The member then has no claim and is ticked, which makes it contained.
- **Dismissed put-back uses `seen`.** That's the state the backlist checks (`releases.server.ts`, `initialState: "seen"`) give backlist books. The comparison treats `new` and `seen` alike as a pending missing row.
- **Shown entries at a whole main number.** The representative choice is computed exactly as today, and a shown entry competes as any entry does. If it wins, nothing about the old winner changes from today's behaviour, because today's winner would have been the same entry. The exemption only stops a losing shown entry from being hidden; it goes to Other, tagged `#N`. Both rows show.
- **Merges move rows unconditionally.** A moved `series_member_shown` id that matches nothing in the target's list is ignored. A moved `collection_story` whose collection isn't in the target's comparison doesn't show. Neither is an error.
- **A typed story's number** only orders the collection's nested rows and is displayed. It isn't a series position and never affects other rows.
- **A collection in the main group** shows no nested rows. That covers both its typed stories and today's rule for contained rows: in main, contained members stay at their own number. Its typed stories stay stored but are neither shown nor counted until the collection is outside main again.
- **Fold state** is keyed by the collection's work id.
- **One menu open at a time.** Opening a menu closes any other open one. An open menu or form survives revalidation; uncontrolled `<details>` with stable keys meets both.
- **The e2e scenarios required:**
  - a row action works from the ⋯ menu (Add from a missing row);
  - fold and unfold a collection;
  - add a typed story and see the tally change;
  - Keep only in a collection;
  - put back a dismissed row;
  - put back a hidden entry, then Hide again;
  - Manage series opens, and opens on its own after an add-a-book search.

## Goals

- Corrections for a series can all be made on its page with less scrolling: one title, one menu, folded collections, folded dismissed and hidden lists, and one panel for the rest.
- A collection can hold, and count, a story Hardcover doesn't list.
- A story the user owns separately can be folded into its collection without a script.
- A hidden or dismissed entry can be put back, and a put-back hidden entry survives Hardcover refreshes.

## Non-goals

- Everything in 2-2: status changes from the menu, mark read up to here, add all missing, and quick links.
- Slice 3's cleanup tools: merging duplicates, applying all numbers, renaming to Hardcover's name, clearing suggestions, and Needs review.
- Restyling the unmatched series page's flat work list.
- Remembering a collection's fold across visits.
- Filling a collection's contents from Open Library (parked in 1b).

## Anti-goals

- **Losing an action.** Every action available on a row today must still be reachable from that row's menu, with the same effect.
- **Silent data loss.** "Keep only in…" never deletes a book with read history unless the user explicitly confirms that. Put-back never changes a book's status.
- **Losing your place.** No new action may scroll the page or remount the groups in a way that resets folds or open menus elsewhere.

## Constraints and lessons to carry

- **Review against real data.** For the hidden put-back rules in `groupSeries`, a task-level review must run against a copy of the live DB (`data/app.db` on the main checkout; copy it, never write to it). Rules derived from fixtures were wrong on real data in 1a.
- **Tests that can fail.** Give every expect-empty test a positive control, and give every ordering test out-of-order input. Absence assertions were this project's dominant defect.
- **e2e** takes about 16 s, so subagents can run it. Wrap long runs in `caffeinate -ims` and stay on AC power.

## Left to the builder

- The menu component's markup and positioning, and how its inline forms open.
- How typed-in stories are represented in the comparison (see above).
- Where the toggle's state lives, as long as it survives revalidation.
- Migration numbering (next is 0014) and file layout.
- The exact Tailwind spacing.

## Calls made during design, not by the user (check these)

1. Missing rows get no Hardcover link in 2-1.
2. A typed-in story can have an optional number.
3. "Keep only in…" reuses the remove-from-library history check and `deleteWork`.
4. Putting back a dismissed entry sets its release to `seen`, so it reappears in the inbox.
5. Put-back is offered for every hidden reason, with a "Hide again" undo.
6. A put-back entry that loses a whole main number goes to Other, tagged `#N`.
7. The fold state is not remembered across visits.
8. "Manage series" opens on its own when a search, message or error inside it needs to be seen.
