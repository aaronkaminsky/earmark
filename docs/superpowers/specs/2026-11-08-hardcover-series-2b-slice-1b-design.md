# Hardcover series 2b, slice 1b: collection contents, and placeholder entries

This builds on 2b slice 1a, the grouped series page (`docs/superpowers/specs/2026-11-05-hardcover-series-2b-design.md`, PR #73). It does two things: it replaces that spec's "contents are looked up from another source" with hand-ticked contents, and it fixes a problem parked from 1a, where an "Untitled" placeholder could show as "next up".

## Why

The user owns *Side Jobs* and *Brief Cases*. Between them, the two collections hold about 20 of the Dresden stories that Hardcover lists on their own. The grouped page shows those stories as **missing**, though the user has read them. The 2b design decided that stories inside an owned collection count as owned.

### Measured 2026-11-08: no source covers both collections

| | Side Jobs (user's ISBN 9781841499208) | Brief Cases (user's ISBN 9780356511719) |
|---|---|---|
| Open Library `table_of_contents` | None on any of its 4 editions, or on the 1 edition of a duplicate work (OL17443140W) | A full 12-story list on 1 of its 7 editions (US hardcover 9780451492104, not the user's edition). All 10 stories that Hardcover lists for Dresden match by title. |
| ISFDB | The REST `getpub.cgi` API finds both editions but returns no contents. Contents are only on the HTML `pl.cgi` pages, which sit behind a Cloudflare bot challenge, so the app can't fetch them. | Same |

**Scale.** Of the Hardcover-flagged compilations the user owns, almost all are comic trades, and the Volumes/Issues switch already handles those. Only Side Jobs and Brief Cases are story collections with stories listed separately in the series. Murderbot Vol. 3 and Taltos are flagged too, but they may not be story collections.

## What the user decided (2026-11-08)

- **Contents are ticked by hand.** There's no Open Library or ISFDB lookup. The user ticks once which of the series' books a collection holds. This replaces the 2b design's "looked up from another source"; the goal, that read stories don't show as missing, is unchanged. The user chose this over "Open Library where it has contents, by hand otherwise" after seeing what each would be like to use.
- **The page as mocked up.**
  - An owned collection's row gets a **"Contents…"** button.
  - The button opens a checklist of the series' books, grouped like the page, with stories first and the main series collapsed.
  - A ticked story shows **"✓ in Side Jobs"** with the collection's status.
  - A story the user also owns as its own book keeps its own row, tagged **"also in Side Jobs"**.
- **Stories held only through a collection are listed under it, indented**, not at their own number. Each still shows its number. The user's words: "Since I would get or check out the collection to read the stories it makes more sense to me to see the items grouped that way." They are **always shown, not folded away**: "so I can see them all at once but they are visually organized in the collection."
- **Placeholders are hidden.** The user saw this in the playback and said "looks good".

## Collection contents

### What is stored

Each record says "library work W (the collection) contains Hardcover book B (a series member)". It is keyed by the Hardcover book id because most stories are not works in the library. A new table:

- `collection_content(collection_work_id → work.id ON DELETE CASCADE, hardcover_book_id text, created_at)`, with primary key (collection_work_id, hardcover_book_id).

It stores no series id: a collection's contents are the same on every series page it appears on.

**Work merge** (`mergeWorks`, `app/lib/catalog.server.ts`) moves the source work's contents to the target, ignoring duplicates. **Work delete** removes them through the cascade. **Removing a work from a series** leaves its contents alone.

### Where "Contents…" appears

On a row of kind `owned` or `assumed` (one library work) that is **outside the main group** and whose Hardcover entry is a **compilation or an anthology**. That covers stories, spinoff and Other rows, and a rescued row in Other whose reason is `anthology`. The button shows the count of ticked books, e.g. "Contents… (10)".

Today `groupSeries` adds the `collection` tag only in the stories and Other groups, and `GroupedMember` doesn't carry the `compilation` or `anthology` flags. So `GroupedMember` gains those two booleans, and the button keys off them, not the tags. Without the flags, a collection in a spinoff group could never get the button.

**Not shown:**
- on main-series rows: in Volumes mode those are comic trades, and they contain issues the page doesn't list;
- on duplicate rows, which are slice 3's to merge.

### The checklist

The checklist opens in place under the row (a `<details>`-style disclosure is fine) and is one form with a "Save contents" button.

**What it lists:**
- every **visible** member of this series except the collection itself, under the page's group headings;
- **Short stories & novellas** first, then spinoffs and Other;
- the **Main series last, collapsed**;
- each entry's number and title;
- already-ticked entries checked.

Hidden members, e.g. "few readers" ones like *B is for Bigfoot*, aren't listed.

**Saving** replaces this collection's ticked set **for this series' members**. Ticks the collection has for books outside this series' list are left alone.

**Saving also handles the inbox.** It sets every `new` or `seen` release row of this series' follow whose match key belongs to a newly ticked member to `added`. That's the state a link gives a release (`markRelease`). Unticking reopens nothing: the release stays `added`, and the comparison shows the story as missing again. On an unfollowed series, saving stores the ticks and skips the inbox step, since there's no follow to update.

### How a ticked story shows

A new comparison row kind: `contained { member, collection: LibraryWork }`.

- It applies to a member that **no library work claims** and that is ticked in a collection which is **itself a claimed work in this series' comparison**, as an owned, assumed or duplicate row. If the user removes the collection from the series, its stories go back to missing on that page.
- If two collections hold the member, the first collection in page order takes it (group order, then group position, then title). The row is tagged "also in" the other.
- **A member a library work claims stays `owned`/`assumed`**, in its normal place, and gets the tag `also in <collection title>` for each ticking collection the comparison claims.

**Done and progress:**
- A `contained` row is done when its collection's work is done (read / abandoned / excluded).
- It counts in its group's read/total like any other row, and the collection row counts too.
- A dismissed release for a member doesn't override `contained`: containment wins over dismissal.

**Placement, in the outside-main groups.** A `contained` row is listed directly under its collection's row, indented, in the collection's group, ordered by its own number then title.
- It is **always visible**, and shows its own number and **"✓ in Side Jobs"** with the collection's status badge.
- It moves to the collection's group even when Hardcover put it in another group, and counts in that group's tally.

**In the main group**, a contained member stays at its number and shows "✓ in <collection>". The main group's next-up numbering stays intact.

**Next up** never names a `contained` row by its own title: what the user would go and get is the collection.

**Outside main.** The stories sit right after their collection, so an unread owned collection comes up first and is named as itself. A read collection's stories are done.

**In the main group.** A contained member is done exactly when its collection is, so it moves `lastDone` like any done row. If it is the main series' next unread book, the `main` slot holds the **collection's** title and workId. The main series is then not finished, so `also` stays null.

The real library has no such case, so it only needs to be correct, not polished. The dashboard widget reads the same standing, so it follows.

### The release check

The weekly sweep (`app/lib/releases.server.ts`, the Hardcover member loop) skips a member that's ticked in any collection which is a library work, as it skips an owned one. Without that, a story ticked before its first check would still be inserted as a new release.

The second insert loop in that file is the author-search fallback, for Open Library and Google Books candidates. It runs only for series that aren't matched. Its candidates carry no Hardcover ids, and contents can only be ticked on a matched series, so it is unchanged.

## Placeholders ("Untitled")

Hardcover lists announced books under a placeholder title. In the real library:
- Thursday Murder Club #6 "Untitled" (14 readers, dated 2026-12-31);
- Dungeon Crawler Carl "Untitled" (2034);
- Locke & Key "Untitled Hill 3 Of 3".

The user has dismissed all three from the inbox by hand. Before that, the Thursday Murder Club one could be "next up".

**The rule:** a member whose title matches `^untitled\b` (case-insensitive) is hidden with a new `HiddenReason`, **"placeholder"**, before any other rule runs in `groupSeries`. So it:
- lists under "Show N hidden" as "Untitled — placeholder";
- is never a group row, so never next up and never counted;
- isn't in `listMembers`, so the release check never inserts it.

When Hardcover gives the book a real title, it groups normally and the next check offers it. As with every hidden member, one the user owns is rescued into Other, tagged "placeholder".

The three existing dismissed release rows are left alone.

## Goals

- Read stories in an owned collection stop showing as missing, and count toward progress.
- The page lists them with the collection they're read in.
- Placeholders stop surfacing as books.

## Non-goals

- Any external contents lookup. "Fill from Open Library" (pre-ticking the checklist from an Open Library `table_of_contents`, for the user to review and save) is parked in the ROADMAP for when the user owns more collections.
- Ticking hidden members, or contents for main-series compilations.
- Changing a story's status in place (slice 2).

## Anti-goals

- **A tick that silently decides more than the user ticked.** Containment only covers the members ticked for that collection, never a guess from numbers.
- **Contents that make a series look done while the collection is unread.** A story counts as read only when its collection is read.
- **Losing a user's ticks** on a work merge or a Hardcover list refresh. Ticks are keyed by Hardcover book id, so a refreshed list keeps them as long as Hardcover keeps the book.

## My calls (the user hasn't seen these choices spelled out)

- Ticks are keyed to Hardcover book ids and not scoped to a series.
- "Contents…" appears only outside the main group, on rows whose Hardcover entry is a compilation or anthology.
- The checklist lists visible members only.
- Saving sets pending releases for ticked members to `added`; unticking doesn't reopen them. On an unfollowed series, saving stores the ticks and skips the inbox step.
- If two collections hold a story, the first in page order takes it.
- A contained main-series member that's next unread puts its collection's name in the "next up" main slot.
- Placeholder matching is `^untitled\b` only. TBA/TBD aren't in the real data.
- In the main group, contained members stay in place rather than nesting.

## Left to the builder

- How `contained` threads through `compareSeries` / `groupComparison`. Containment could be passed to `compareSeries` as a map, or applied in `groupComparison`.
- The loader query for contents, and the action intent name (e.g. `compare_contents`).
- Markup details within the mockup: indentation, tag wording, where the count sits.
- The migration number (next after 0012).

## Verification

- **Unit tests cover:**
  - containment (contained vs owned-plus-tag, the two-collection rule, a collection removed from the series);
  - nesting and ordering, using out-of-order input;
  - done/tally;
  - next up naming the collection;
  - the release-check skip;
  - merge carry-over;
  - the placeholder rule, with a positive control: a real title starting "Untitled…" is caught, and "The Untitled Project" is not.
- **e2e:** tick contents on a fixture collection and see the nested "in …" rows and the updated count.
- **Real-data check**, the lesson from 1a: on a copy of the live DB, tick Side Jobs and Brief Cases with their real contents. Report:
  - the Dresden stories group's read/total before and after;
  - Dresden's next up;
  - that Thursday Murder Club's "Untitled" is hidden.

  Per-task reviews for the grouping and placement rules run against that copy, not only fixtures.
