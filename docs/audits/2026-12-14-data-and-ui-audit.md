# Data and UI audit — 2026-12-14

A fresh-eyes pass over the library and the app, toward the goal: **the books and series I track match reality**. Everything was checked on copies (a backup of `data/app.db` taken 2026-12-14, and a separate copy of the app on port 3040); nothing in the real library was changed. Followed series (54) came first, then the rest (1,079 books, 98 series).

Findings are ranked by how much they get in the way of a correct library. Each has a recommendation of one of three kinds: **fix once** (a one-time data fix), **show it** (make the problem visible), **fix it fast** (make the fix quick).

## Headline

The library is in better shape than the planned "cleanup tools" assumed: no Tidy duplicates, no pending author-search suggestions, one missing book. But the checks the app runs miss most of what is actually wrong. The real problems are of four kinds the app can't see today: **comic series where Hardcover mixes single issues with collected volumes**, **two books holding the same number**, **a book filed in the wrong series**, and **series never compared with Hardcover**.

## 1. Hardcover's comic lists mix single issues with volumes, and the app trusts them

The biggest source of wrong data, and it feeds Now, progress and Add all.

- **Crowded:** Hardcover numbers issues #1–6, then Vol. 2 at #7. The series page says "Main series 1/7", "Next up: Crowded #1", though three volumes are read. Six single-issue records (`Crowded #1`–`#6`, works 1061–1066) were added as Want to read on 2026-11-21, apparently by "Add all missing". Vol. 1 shows as "other edition", Vol. 3 as "not in Hardcover's list". The page offers "position 2 → 7", which would make it worse.
- **The same numbering** (Hardcover numbers a volume by its first issue) in **Hit-Girl** (Vol. 2 → 5, Vol. 3 → 9), **Crossed +100** (Vol. 2 → 7; Vol. 3 is stored as **#13**), and **The Autumnlands** (Vol. 2 → 7).
- **Runaways:** six read records "Runaways (2003-2004) #1, #2, #3, #9, #11, #12" sit beside the volumes, and Vol. 1 shows as missing. They were created 2026-10-28 with no edition and no history; "#1" is probably the Vol. 1 you read.
- **Bitch Planet:** "Bitch Planet #1" (read) and "Vol. 1" (want to read) both hold #1.
- **Hellblazer:** Hardcover's list has *Vol. 14: Good Intentions* at #1, so Now's Up next recommends it as the next Hellblazer to read.

**Recommendations**

- **Fix once:** remove the six Crowded issue records; decide Runaways' and Bitch Planet's issue records (pair #1 with Vol. 1, remove the rest); fix Crossed +100 Vol. 3 to #3 and Hellblazer Vol. 14 to #14.
- **Fix it fast:** let you mark a Hardcover entry "single issue, not a volume". It then drops out of the numbering, progress, Next up and Add all, for good.
- **Show it:** flag a "#N"-style issue title inside a series tracked as Volumes.
- **Drop** the planned "Apply all Hardcover numbers": for comics it would write these wrong numbers in bulk.

## 2. Two books with the same number are invisible

Tidy says **0 possible duplicates** and the comparison found **0 duplicate rows**, yet **7 followed series have two books at one number**: Bitch Planet (#1), Crowded (#1, #2, #3), Runaways (#2, #3, #9, #11), Hellblazer (#11: *Last Man Standing* and *Rake at the Gates of Hell*), The Losers (#2: *The Losers* and *Book Two*), We Solve Murders (#2). Some are issue-vs-volume (above), some are real duplicates (The Losers), one is a misfile (below). Tidy's duplicate check looks for matching titles and identities, so different titles at the same number never meet.

**Recommendations**

- **Show it:** a "Same number twice" check in Tidy, and a mark on both rows of the series page.
- **Fix it fast:** from that mark, offer Merge (the existing preview), "Remove from this series", or "Set number".

## 3. A book filed in the wrong series

*The Impossible Fortune* is in **We Solve Murders (#2)** and **Thursday Murder Club (#5)**. It's Thursday Murder Club #5. On the We Solve Murders page it appears under "Not in Hardcover's list" with nothing saying it belongs to another series, and it's the series' "Last read".

**Recommendations**

- **Fix once:** remove it from We Solve Murders.
- **Show it:** on "Not in Hardcover's list" rows, say "also in Thursday Murder Club (#5)" when the book is in another series.

## 4. Numbering gaps, buried under deliberate unnumbered stories

Real gaps in followed series: **Baltimore** (*The Plague Ships* and *The Curse Bells*, read, have no number: they are Vols. 1–2), **Black Science** (Vol. 6 unnumbered, Vol. 5 not in the library), **Dresden Graphic Novels** (no #1, #2), **Moon Knight** (no #3, #4).

Tidy's "Series links with no position" (107) is the place these should surface, but about 60 of the 107 are short stories and collection contents that are unnumbered on purpose: Old Man's War 20, Dresden 15, Who HQ 12. The real gaps are lost in it, and it's most of Tidy's badge of 156.

**Recommendations**

- **Fix once:** number Baltimore 1–2 and Black Science 6.
- **Show it:** leave out of that list stories held in a collection and series where nothing is numbered; put followed series first; and add a "missing number" check (1, 2, _, 4) for followed series.

## 5. Series never compared with Hardcover

- **Followed, unmatched:** Die, Girl Genius, Sea Serpent's Heir, Three-Body trilogy (Hardcover calls it "Remembrance of Earth's Past"); Moon Knight was unlinked. These get no missing-book detection and no comparison.
- **Not followed, never checked: 45 series**, 13 with three or more books (Pokémon Adventures 40, A Series of Unfortunate Events 12, Who HQ 12, Narnia 7…). Possibly two names for one series: "Tales of magic" and "A Tale of Magic".

**Recommendations**

- **Show it:** a Tidy entry "Followed series not matched on Hardcover".
- **Fix once:** match Three-Body by pasting its Hardcover id.
- **Later:** a way to match an unfollowed series without following it, if you want those complete too (question below).

## 6. Smaller data notes

- **25 books matched by guess** (ISBN, title or number) rather than a confirmed link, e.g. Gideon Falls 5, Criminal 4. They display fine; a "confirm all" per series would firm them up. Low priority.
- **Series names differing from Hardcover: 4**, two only by "(Collected Editions)". The planned rename tool has little to do; the existing rename is enough.
- **Read dates:** 15 of 894 read books have a date (the library import had none). "Last read" and Recently changed lean on dates. Already on the ROADMAP under Library maintenance.
- **Old author-search suggestions:** 0 pending. The planned "clear suggestions" tool has nothing to do.

## UI friction

1. **The Series list shows no health.** It shows follow status and unread count, so a series with two books at #2 or an unmatched series looks the same as a clean one. *Show it:* a small "needs attention" mark (or filter) driven by the checks above.
2. **A series page spreads its problems out.** Same-number pairs aren't marked, number differences are small orange text, "Not in Hardcover's list" sits at the bottom, and "Progress" and "Next up" trust Hardcover's list even when it's wrong (Crowded, Hellblazer). *Show it:* a short "Problems in this series" line under the title with jump links; make Next up skip entries marked as issues (item 1).
3. **A book page doesn't say where the book came from.** *Runaways (2003-2004) #1* has no edition, no history and no year, and nothing says it was added 2026-10-28 from Hardcover. Judging whether a record is junk needs that. The "Editions & history" heading shows with nothing under it. *Show it:* "Added <date> from <import / Hardcover / scan / by hand>".
4. **Tidy's badge (156) is mostly noise:** 107 unnumbered links (item 4), 33 releases. The checks that would catch the real problems (items 1–5) aren't there. *Show it:* reshape Tidy around the checks above.
5. **Now trusts the bad numbers:** Up next shows *Hellblazer, Vol. 14* as next. Fixed by items 1 and 2.
6. **Library renders all 1,079 books on one page** (about 80,000 px tall). Fine for ⌘K and filters, slow to scroll. Low priority.

## Recommended order

1. **A one-time data fix** (script, backup first), covering the "fix once" items above. Biggest immediate gain, no new code in the app.
2. **"Same number twice" and "issue in a Volumes series"** checks, shown in Tidy and on the series page, each with its fix (merge, remove, set number).
3. **Mark a Hardcover entry "single issue, not a volume"**, so Hardcover's comic lists stop pushing issues into numbering, Next up and Add all.
4. **Reshape Tidy's data gaps:** unnumbered list without deliberate stories; missing-number check; followed series not matched.
5. **Series list "needs attention"** mark, then the book page's "Added … from …".

**Drop from the old plan:** Apply all Hardcover numbers (harmful for comics), Clear suggestions (nothing to clear), Rename to Hardcover's name (four cases, manual rename exists). Keep **Merge from the series page**, but as the fix behind "Same number twice".

## Questions for you

- **Children's books.** Pokémon, Who HQ, The Baby-sitters Club, Just Grace and others are all read and unfollowed. Are they yours to keep complete, someone else's reading you want kept but not tracked, or noise from the library import?
- **Runaways and Bitch Planet issue records:** did you read the single issues, or are these the volumes recorded under issue entries?
- **Unfollowed series:** do you want those complete and correct too, or only accurate as a record of what you read?

## Your notes, 2026-12-15 (with what I found)

1. **"Add to series" on an author follow's release.** For a creator follow the button does the same as "Library only" (no series to link). It should read "Add" there, with "Other series…" to file it.
2. **Looking up an unfamiliar release without losing your place.** A web-search link already exists on every release row (a small gray magnifier after the provider name, new tab), easy to miss. No pending release (116) carries a description in its stored data. Options: a visible "Look up" link (small), or an expandable row panel with Hardcover's description and series membership (larger, a lookup per expand).
3. **Dungeon Crawler Carl: Crocodile, Vol. 1 (work 1112)** is in Dungeon Crawler Carl with no number, so it's a data gap. Tidy pairs it with *Dungeon Crawler Carl* (work 779) as a possible duplicate: the duplicate key drops everything after the colon. The only action is "Keep this one" (merge); there's no "not duplicates" answer.
4. **No pattern for books outside the main numbering.** A series link either has a number or is a gap (Ignore exists only in Tidy). Needs a first-class "not one of the numbered books" state, possibly with a kind (side story, novella, companion, anthology). Same root as finding 4 above.

## Your answers, 2026-12-19

- **Children's books** are noise: someone else's reading, from the library import.
- **Runaways and Bitch Planet:** you read the volumes, not single issues; the issue records stand for volumes.
- **Unfollowed series:** an accurate record of what you read is enough; complete and correct is optional.

Open items from this audit are tracked in `ROADMAP.md`.
