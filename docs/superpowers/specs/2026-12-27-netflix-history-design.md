# Load Netflix viewing history

Part 2 of Movies and TV (`2026-12-26-movies-tv-design.md`), now that the file's layout is known. Where the two differ, this
one holds. Titles here are invented. Status: approved 2026-12-27.

## Why

Years of viewing sit in a file Netflix will send on request. Typing it in is not realistic. But an account's history is not
one person's: it holds trailers, clips, things given up on in minutes, and whatever others played on the same profile. So
the work is in the sorting, and the app should do most of it.

**Goals**

- Films and seasons watched are in the library, with the dates.
- Nothing is added that the user has not seen on the review page and left ticked.
- Reviewing a long history is bearable: one line per show, sorted, done in as many sittings as it takes.

**Not goals:** Prime Video, Peacock and Disney+ files; a record of every episode; spotting that a season was watched twice;
ratings from Netflix.

**It would be a failure if** old shows filled Now, Next up, Releases, phone alerts or Tidy up, or if a file loaded twice
doubled anything.

## Approaches considered

- **A. One long list**, newest first, tick what is yours. Simplest, but the user does all the sorting.
- **B. Sorted piles (chosen).** The app guesses which pile a title belongs in, and the user corrects it.
- **C. Import everything, tidy later.** Fastest to start, but it fills the library with other people's viewing.

For seasons only partly watched, the choices were Abandoned, leaving them out, or Watching for recent ones. **Chosen:
Abandoned, unless the user presses "Pick up again".** This replaces the earlier rule, "partial ones watching".

## Loading the file

On Import, a Netflix section takes `ViewingActivity.csv`. The browser reads the profile names and asks which is the user's.
Only that profile's rows are sent to the server. The file itself is not kept.

These rows are dropped, and the page says how many of each:

- Anything with a `Supplemental Video Type`: trailers, teasers, clips, recaps.
- Any film or episode watched for under 5 minutes in all.

Auto-play alone is not a reason to drop a row: Netflix also marks the next episode that way when it follows on by itself.

The rest become one item per show or film:

- "(Episode 4)" in the title marks television. "Harbor Lights: Season 2: The Pier (Episode 4)" is a show, a season and an
  episode. Season may also be written Series, Volume, Part, Book, Chapter, Limited Series or Collection.
- Everything else is a film until TMDB says otherwise.
- Start times are UTC and become the local day.

## Matching

Items are looked up at TMDB in the background, as scans are, with progress on the page. A long history takes several
minutes. It survives a restart, and an outage leaves the rest waiting to be tried again. This sends the titles being looked
up to TMDB, as the Add page does, and nothing else: no dates, profile names or account details.

A match counts only if the names agree once tidied. If several share the name, those that came out after it was watched are
passed over, a year Netflix gives settles it, and of several shows the one whose seasons fit is used. If that still leaves
more than one, the most popular is used, marked "Check this", with the others one press away. If all came out too late, the
first is only a guess. Something with no film match is tried as a show, and the reverse. A name that fits only once
words are taken off ("Fog: IMAX", "NOVA: Salt Works") is a guess: filled in under "Couldn't match", unticked, for the user to
confirm. When these rules improve, what they couldn't match is looked up again. A season is placed
by its number; "Limited Series" is season 1 of a show with only one. A season TMDB doesn't
have, or dates after it was watched, is left for the user to place.

## The review page

```
Netflix history                          212 of 640 decided
[ Probably yours 310 ] [ Children's 60 ] [ Barely tried 40 ] [ Couldn't match 18 ] [ Done 212 ]
Year: All v    Tick all shown · Untick all shown

[x] Harbor Lights       TV · 2016-2019                    Change match · Follow
      Season 1   10 of 10 episodes     Watched
      Season 2   4 of 10, stopped at 4 Abandoned          Pick up again
[x] Night Ferry         Film · 2018 · March 2019          Watched
[ ] Fog                 Film · 2005 · Check this          Change match

                                   Add 48 ticked      Leave out 2 unticked
```

| Pile | What goes in | Starts |
|---|---|---|
| Probably yours | Everything not below | Ticked |
| Children's | Shows TMDB files under Kids; films under both Family and Animation | Unticked |
| Barely tried | Shows with one episode watched in all; films watched for under two thirds of their length | Unticked |
| Couldn't match | No match, or no season could be placed | Unticked, with a search in the row |

Something that fits two piles goes in the lower one in the table. The year filter goes by when it was last watched.

- Ticks, matches, statuses, Follow and Pick up again are saved as they are made, so the page can be left at any point.
- **Add ticked** and **Leave out unticked** act on the rows shown (up to 50 at a time). Both move the rows to Done.
  Done lists what was added and what was left out, and something left out can be put back in its pile.
- Each press of Add is one step in Undo, for the usual hour.
- A season can be unticked by itself, or given another status.
- If another profile on the account watched the same title, the row says "Also on another profile". It is a hint only: no
  profile name is stored, and it doesn't change the pile. The browser works it out and sends the mark with the row.

## What a season or film becomes

- **Season, Watched:** every episode TMDB lists was watched, allowing for one missing from a season of 4 to 9 episodes and
  two from a season of 10 or more.
- **Season, Abandoned:** anything less. It keeps the last episode reached: the highest number watched. The season's page
  shows "Stopped at episode 4 of 10".
- **Pick up again:** the season becomes Watching with that episode as its bookmark, and so appears on Now.
- **Film:** Watched if at least two thirds of its length was watched (40 minutes if TMDB gives no length), otherwise Abandoned.
- The show's other seasons are listed with no status, as when a show is added by hand.
- **Not followed** unless Follow is ticked. An imported show that isn't followed is also kept out of Tidy up's suggested
  follows, using the same record as dismissing a suggestion there.

**Dates.** A watched season gets one date: the day its last new episode was watched. A film gets one per viewing; sittings
within 30 days count as one. An abandoned season or film gets no finish date, since it wasn't finished; the days it was
first and last watched are kept with the record, and its page shows the last.

**Already in the library.** The row says so and shows the status there. Status, rating and notes stay. A date is added only
if the item is marked Watched and has none.

**Loading again.** Titles already decided stay decided, and undecided ones take the newer figures. A viewing already recorded
from Netflix is not added again. So the same file adds nothing, and a later file brings only what is new.

## Storage

Uses the import tables, as scans do, with source `netflix`. Two changes:

- **One new column, `import_item.choice`** (text, may be empty): the user's ticks and choices for that row, saved between
  sittings. This is the only change to the tables, and existing rows are untouched.
- `netflix` becomes an allowed source for a viewing. That is a rule in the code, not in the database.

The library import list on the same page skips these batches, as it does scans, and "Added from" says "from Netflix history".

TMDB data can't be kept over six months. Matches on undecided rows are looked up again after 90 days and cleared at 180;
decided rows keep only TMDB's number.

## Privacy

The file and real rows from it never go in the repository, tests, PRs or logs. Tests use invented rows in the same layout. A
check against a real file runs on a copy of the library and reports counts only, in private. No new packages.

## Tests

Unit: reading rows (quotes, commas and colons in titles, every season word, odd labels); what is dropped; grouping; piles; the
watched rule at each season size; dates across midnight and time zones; adding, undoing and loading twice; library items keeping
their status; no follow, suggestion, alert or Next up entry from an import; six-month clearing. Browser: load a file with two
profiles, decide a pile, leave and return, add, and undo.

## Left to the builder

Wording, layout details, how matching is scheduled, and splitting this into two PRs: reading and matching first, then review
and adding. The first would not be linked from Import until the second lands.
