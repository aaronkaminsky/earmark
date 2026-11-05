# Hardcover series comparison 2b: grouped series pages and cleanup tools

This builds on 2a (`docs/superpowers/specs/2026-10-31-hardcover-series-compare-design.md`, PR #66). It replaces that spec's "2b" and "Needs-review worklist" sections.

## Why

The user wants to spend an afternoon making every tracked series in their library complete and accurate: every book in the series, novellas and spinoffs included, with duplicates merged. 2a added the comparison with Hardcover's list. The final review of 2a, run against the real library, showed that the comparison is built on a list that drops too much:

- `canonicalMembers` (`app/lib/series-match.ts`) **drops every book Hardcover flags as a compilation**. For comics that's the volumes themselves: all six Locke & Key trade paperbacks are flagged. The user's volumes therefore land in a side section, and the real library showed **zero duplicate rows**, though Gideon Falls and Locke & Key have real duplicates.
- **It drops every unnumbered book** in a series that has numbers. Every book in a series with no numbers at all (Dragaera) is kept, but in one undifferentiated list.
- **It keeps one record per number by reader count.** At Dresden 10.3, that picks the multi-author anthology *Mean Streets* (114 readers) over the Dresden story in it, *The Warrior* (48).

The same list decides which new releases slice 1 offers, so the books it drops are never suggested either.

The user's two biggest pain points in that afternoon of cleanup:
- After adding a book, they go to its page to correct its status, then come back to the series. Most added books were read years ago.
- When a list "doesn't look right", they hunt for a definitive list online, on the author's site or Wikipedia, to compare.

## What the user decided (2026-11-05)

- **Volumes or issues, per series, defaulting to volumes.** A switch handles the rare series read as single issues.
- **Unnumbered books are included and grouped**, not dropped. The user's words: "For something like Dragaera there is the main series which I want to be able to see clearly in the list, and there are spinoff series that I also want to track, read, and be notified of new issues. But within the series the different types should be grouped together. But I don't want to see all the noise. Omnibuses, duplicates, and translations are different from spinoffs which are genuinely new books in the series to be read."
- **Short stories and novellas** (Dresden's 2.5, 9.1, 10.3, …) are **their own group**.
- **Anthologies:** when a series story appears in an anthology, the row shows **the story's title**, tagged with something like **[in the anthology Mean Streets]**.
- **Status:** each row's status can be changed in place, and each group offers "mark everything up to here as read". The user confirmed this covers the status pain.
- **Definitive lists:** quick links on the page.
- **The grouped page as mocked up**, plus the cleanup tools and the three-slice order below. The user replied "looks great" and then "looks good".
- **Stories inside a collection the user owns count as owned. Which collection contains which story is looked up from another source.** Hardcover's data can't tell us: its only link is an anthology sharing a story's number. The user chose this over leaving the stories missing and over guessing from numbers ("a story numbered below an owned collection is covered").

  The user owns *Side Jobs* and *Brief Cases*, which between them collect most of Dresden's ~40 in-between stories. Without containment data those stories would all show as missing books the user has read.
- **Progress and "next up" count every visible group, not only the main series.** The user's words: "I want to see if there are books in the series (not just the main series) that I have not read yet … a series where I have read all of the main series but not the sub-series or one-offs is still in progress." Books the user dismissed don't count, so a story they never mean to read can be taken off the count.
  - **Progress is shown per group**, e.g. **Main 17/17 · Khaavren Romances 4/5 · Stories 3/34**. A series is "in progress" while any visible group has an unread, undismissed book.
  - **"Next up" names the main series' next unread book.** Once the main series is all read, it switches to **"Main series done; also unread: The Phoenix Guards (Khaavren Romances)"**, naming the next unread book from the other groups in group order.
  - **The dashboard's "Next up" widget** lists main-series next-ups first, then the "also unread" kind in a subtler style.

  The user chose this (option A) over a single combined count with a cross-group "next up".
- **The first sweep after this ships may fill the releases inbox once**, with the books the wider lists newly reveal: novellas, spinoffs and in-between stories. The user accepted this over keeping older books on the series pages only. There is no backfill and no special seeding: newly revealed books arrive as ordinary `new` sweep rows.

## What the cached Hardcover data shows (measured 2026-11-05 on a copy of the library)

The member query (`SERIES_MEMBERS` in `app/providers/hardcover.server.ts`) returns, per entry:
- `position`;
- `title`, `release_year`, `release_date`;
- `compilation`;
- `users_count`;
- authors.

It returns no language, no `featured` flag, and no other series memberships. The ISBN lookup (`BOOK_BY_ISBN`) does return each book's series memberships.

- **Dragaera (Hardcover 9980) is an umbrella with 41 entries and no positions** (one junk entry has position 0). Its books also belong to:
  - **Vlad Taltos (2988)**, the numbered main series, e.g. Jhereg, Yendi, Tsalmoth;
  - **The Khaavren Romances (25977)**, the spinoff;
  - **The Viscount of Adrilankha (28336)**, a sub-series of the spinoff (Paths of the Dead, Lord of Castle Black, Sethra Lavode).

  Brokedown Palace and The Baron of Magister Valley belong to the umbrella alone.
- **The noise in Dragaera** is:
  - compilations flagged as such (The Book of Jhereg, The Book of Dzur, …);
  - duplicate records of the same book with 0–4 readers (a second "Dragon" with 0, "Baron of Magister Valley" with 4, "Taltos the Assassin" with 3);
  - a graphic-novel adaptation by a different author (Alan Zelenetz).
- **Locke & Key (3404), 31 entries.**
  - Positions 1–6 each have the real volume (249–822 readers) **flagged as a compilation**. Alongside it sit master editions, slipcases and omnibuses at the same number (1–60 readers).
  - Unnumbered: two genuine spinoffs, Heaven and Earth (59 readers) and The Golden Age (28). Also French, Polish, Hungarian and Russian translations (0–2 readers each).
  - Each volume also belongs to its own Hardcover series of single issues (e.g. "Locke & Key: Welcome to Lovecraft", 9091).
- **Gideon Falls (13036), 17 entries.** The same pattern, but its volumes are **not** flagged as compilations. The compilation flag is unreliable either way.
- **The Dresden Files (990), 111 entries.**
  - Each integer position has one dominant record (e.g. Storm Front, 3,817 readers), plus translations (0–3 readers each), box sets ("Books 1–4", flagged as compilations), an occasional duplicate, and multi-author anthologies.
  - About 40 short stories and novellas sit at fractional positions with 30–250 readers each. Some sit at the same number as the anthology that contains them: 10.3 has *The Warrior* and *Mean Streets*; 7.3 has *I Was A Teenage Bigfoot* and *Blood Lite III*.
- **Transmetropolitan is matched to "Transmetropolitan (Brazil)" (41730), the wrong series.** Its entries are volumes 1–2 and then "2-in-1" editions. This is fixed by hand with the existing paste-a-link control. Runaways' matching to "Runaways (2003-2009) (Collected Editions)" shows Hardcover keeping separate "(Collected Editions)" and "(Single Issues)" series for some comics.

## Goals

1. **A matched series page shows the series as groups**, in this order:
   1. **Main series:** the numbered books, one row per number.
   2. **Spinoff groups**, one per Hardcover sub-series, each in its own order.
   3. **Short stories & novellas:** in-between numbers, plus collections and anthologies.
   4. **Other books in this world:** genuine books in the series that belong to no other group.
   5. **Hidden:** noise, collapsed behind "Show N hidden", each entry with the reason it was hidden.
2. **Every group except Hidden** shows owned and missing rows, offers Add and Dismiss, and feeds new releases, so slice 1's sweep surfaces new spinoffs and novellas too.
3. **Anthology rows** show the story's title with the tag "in the anthology <title>". Where Hardcover has only the anthology at that number, the row shows the anthology's title with an "anthology" tag.
4. **A per-series "Track: Volumes · Issues" switch, defaulting to Volumes.** In Volumes, compilation-flagged entries can be main-series rows. In Issues, they behave as today.
5. **Status is changed in place.** Owned rows have a status dropdown that saves without leaving the page. Each group has "mark everything up to here as read".
6. **"Add all missing as <status>"** per group.
7. **Quick links on the page:**
   - the series on Hardcover;
   - a Wikipedia search for the series name;
   - a web search for "<series name> reading order".
8. **Cleanup tools:**
   - merge duplicates through a preview;
   - apply all Hardcover numbers after a preview;
   - rename the series to Hardcover's name;
   - clear the old author-search suggestions (13 pending on matched series as of 2026-11-05);
   - a "Needs review" filter on `/series`.

## Non-goals

- Editing Hardcover, or contributing data back to it.
- Importing or parsing a definitive list from Wikipedia or an author's site. The links only open a search.
- Notifications outside the app. "Be notified" means the releases inbox, since Phase 3 notifications are unbuilt.
- Per-book series membership editing beyond what exists (Remove from series, position box).
- Unmatched series. They keep today's list.

## Anti-goals: what would make this a failure even if it worked

- **Groups flooded with noise.** If Dresden showed 100 "missing" rows of translations and box sets, or Dragaera listed omnibuses as missing, the page would be worse than today. Hiding must be confident enough that the user rarely needs "Show hidden".
- **Losing the main series in the clutter.** The main group must stay visually first and clear.
- **Network calls on page load.** 2a's rule stands: page loads read only the cache, serving expired rows rather than none, and actions re-fetch.
- **Silently changing data.** Bulk actions (Add all, Apply all numbers, Clear suggestions, Merge) show what they will do before they do it, or affect only exactly what the button names.

## Constraints

- **Hardcover limits:** 60 requests/min (burst 10), 5,000/day. The token is beta and expires 2027-10-23. Fail soft when the token is missing or expired (see the existing `hardcoverAuthRejected`).
- **Grouping needs each member's other series memberships.** Add them to the member query (`book_series { position series { id name } }` on each book), so it stays one request per series. That makes payloads bigger, but the cache already holds lists of up to 111 entries.
- **Keep slice 1's release behaviour stable for owned and dismissed books.** `release.match_key` and dismissed rows must still suppress the same books.
- **Lock-in from 2a:** adding a book you already own never changes its status (2a ruling (d)). In-place status edits are a separate, explicit action.

## Decided by the user

The grouping, the five groups' contents and order, Volumes as the default with a switch, the anthology tag, in-place status with "mark up to here as read", quick links, the slice order, owned collection contents counting as owned, the one-time inbox fill, and progress and "next up" across all visible groups (option A).

## My calls (the user saw these in the playback and didn't object, but didn't choose them)

- **Deeper sub-series** (Viscount of Adrilankha inside the Khaavren Romances) show as a tag on the row, not a nested group.
- **Collections and anthologies sit in the short-stories group**, tagged.
- **Merge from a duplicate row** reuses slice 1's merge preview (`mergePreview` / `mergeWorks`).
- **"Needs review" lists** matched series with any of:
  - a missing book in a non-hidden group;
  - a duplicate;
  - a number differing from Hardcover's;
  - leftover author-search suggestions;
  - a name mismatch.

  Unmatched series are also listed.
- **Noise is hidden, never deleted, and each hidden entry says why.**
- **A book the user owns is never hidden**, even when it looks like noise (e.g. *Locke & Key: Omnibus 1*, a Dresden graphic novel). It stays in a visible group, so it still takes part in duplicate checks.
- **Numbers.** Each group shows its own order: a spinoff uses its sub-series' numbers, e.g. Khaavren Romances 1–5. `series_work.position` keeps holding the main series' number only. "Apply all numbers", the "number differs" mark and "Needs review" only ever compare or change main-series numbers. For an umbrella with no numbering (Dragaera), the main series' numbers are the main sub-series' (Vlad Taltos 1–17).
- **What counts as a spinoff group:** another Hardcover series that holds at least two of this series' visible members that aren't in the main numbering. Single-issue series (e.g. each Locke & Key volume's own issues series) and one-book series don't form groups, so Locke & Key's *Heaven and Earth* and *The Golden Age* fall under "Other books in this world".
- **"Mark everything up to here as read"** changes only books the user owns. It sets them to `read` and leaves `abandoned` and `excluded` untouched. In an unnumbered group, "up to here" means the order shown. Missing books above that point are left to "Add all missing as…".
- **If the collection-contents source turns out to cover the user's collections poorly** (measured in slice 1, below), stories stay missing, and "Add all missing as read" or Dismiss clears them. The grouped page doesn't wait on that source.

## Left to the builder

- **The exact hiding rules.** The data above gives the signals: reader count relative to the series, same-number siblings, a normalized title duplicating a kept row, an author other than the series' authors, multi-author compilations, box-set titles ("Books 1–4", "Collection 13–15", "Boxset"), and non-Latin or translated titles.

  The measured ranges:
  - translations and duplicates: 0–4 readers;
  - genuine unnumbered spinoffs: 19–97 readers (The Desecrator 19, Heaven and Earth 59, The Phoenix Guards 97);
  - in-between stories: 30–250 readers.

  A fixed reader threshold alone will misclassify some entries. Pick rules that sort the five series above correctly, and pin them in tests.
- **How to choose the main group for an umbrella with no numbering** (Dragaera). The likely rule: the sub-series covering the most umbrella members, using its positions.
- **How the Volumes/Issues switch is stored** (a column on `series` is the obvious home), and what Issues mode shows when the matched Hardcover series contains only volumes.
- **Page layout details** within the mockup's structure (group headings with counts, tags, the hidden link).
- **How the three slices map onto PRs and tasks.**
- **Which source supplies collection contents, and how it's matched.** Candidates:
  - Open Library edition records, which sometimes carry `table_of_contents`;
  - ISFDB, which catalogues story contents for SF and fantasy.

  Before building, measure coverage on the user's real collections, *Side Jobs* and *Brief Cases* at least, as Hardcover's coverage was measured before slice 1 of the series source. Then pick the source, or report that none covers them.

  Whatever source is chosen must follow the existing provider pattern:
  - cached, and read cache-only on page loads;
  - failing soft;
  - within that service's rate limits.

  Match stories to member rows by normalized title, plus the series' authors.

## Slices

1. **Grouped page.**
   - the five groups, hiding with reasons, the Volumes/Issues switch, anthology titles and tags, and the extended member query;
   - collection contents: first the coverage measurement, then marking stories inside owned collections as owned, e.g. tagged "read in Side Jobs";
   - per-group progress and the two-kind "next up", on the series page and the dashboard widget.

   New releases come from every non-hidden group, which changes slice 1's sweep. The one-time inbox jump is accepted. Measure the before and after release counts on a copy of the real library and report them.
2. **Status and adding.**
   - In-place status dropdowns;
   - "mark everything up to here as read" per group;
   - "Add all missing as <status>" per group;
   - quick links.
3. **Cleanup tools.**
   - merge duplicates (reusing slice 1's preview);
   - apply all numbers after a preview;
   - rename to Hardcover's name;
   - clear old suggestions;
   - the "Needs review" filter on `/series`.

## Testing notes

- Use fixture member lists modelled on the measured data: a Dragaera-like umbrella, a Locke & Key-like comic with compilation-flagged volumes, and a Dresden-like series with fractional stories and anthologies at the same numbers.
- Assert that every group gets the right rows, and that each hidden entry carries the right reason.
- **Every "hidden" or "not shown" assertion needs a positive control**, because absence assertions are this project's most common defect.
- **Every ordering or precedence test needs out-of-order input**, e.g. anthology readers greater than the story's.
- **Run the final review against a copy of the real database**, as in 2a, to check that the five series above group as described.
