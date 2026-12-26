# Movies and TV: design

Titles below are invented.

## Why

The app was built around books. The user wants the same three jobs for films and shows: record what they have watched, keep
recommendations, and see where they left off in a series, whether that is a TV show or a long run of connected films.
Films, shows and books don't overlap, so it should be easy to look at one side at a time.

Today that isn't possible. The library holds 12 films and shows, none with a cover or a series. Add accepts only books and
graphic novels, every lookup source is a book source, and nothing records a season or an episode.

**It works if** the user can come back to a show after months and see the season and episode to resume from.

**Failure would be:** upkeep per episode; film and TV rows cluttering the book pages; anything a book does today changing.

**Not included:** following directors, writers or actors; ticking off single episodes; where something is streaming;
filling in a long run of connected films automatically (TMDB has no single collection for the largest ones).

## Decided with the user

- A show is a series and each season is an entry in it, with its year and number of episodes.
- "Where I left off" is the season, plus an optional bookmark: the last episode watched.
- One switch for the whole app: Books, Movies & TV, or Both.
- Four parts, each its own plan and PR: (1) add and track, (2) load viewing history, (3) the switch, (4) new releases.
  Part 3 may go before part 2 if the history files are slow to arrive.

## Approaches

- **A, chosen: one switch over the pages that exist.** Reuses what works for books. Risk: forgetting it is on, so an empty
  search says what the other side has.
- B: a separate section with its own pages. Always clear where you are, but much is built twice, with no combined view.
- C: a type filter on each page. Smallest, but set again on every page, and Next up still mixes films with books.

Source: **TMDB**, which covers films and TV in one place. TVmaze needs no key but has no films.

## Part 1: add and track

### What the user sees

Add starts with a choice, `Books | Movies & TV`. A show opens a short form:

```
The Harbor Lights (2019, 4 seasons)
  I've watched through   [ Season 2 v ]
  I'm partway through    [ Season 3 v ]  last episode watched [ 4 ] of 10
  [x] Follow this show
  [ Add ]
```

1. **A film** is added with a status, as a book is.
2. **A show** creates the series with all its numbered seasons. Seasons up to "watched through" are watched, and the one
   underway is watching, with the bookmark. Specials are left out; one can be added by hand.
3. **A recommendation** ("I haven't started it") marks only Season 1 as want to watch. Later seasons are listed on the
   series page with no status, so one recommendation is one line in the Library, not ten.
4. **Adding a show again** adds only the seasons that are missing and changes nothing already recorded.
5. **A season's page** shows its year, episodes and plot, and `Last watched: episode [4] of 10` while it is being watched.
   A film's page shows year and plot. Neither shows ISBNs, editions, pages, Goodreads, Borrow or Buy.
6. **Now** shows a season being watched with its bookmark ("Season 3, episode 4 of 10"). Its show leaves Next up until
   that season is finished; then the next season appears there.
7. **Wording** follows the type everywhere a status is shown: watched, watching, want to watch.
8. **Films and seasons can share a series,** in the user's own order, and a season can be in its show and in a larger series.
   Films and seasons can be added by hand, with no lookup.
9. **The 12 already there** get "Find a match" on their page, which fills in the year, poster and plot.

### Rules

- A season's title is stored with its show, "The Harbor Lights: Season 3", so it makes sense anywhere. The show's own page
  shortens it to "Season 3".
- Finishing a season clears its bookmark. A bookmark can't exceed the number of episodes when that is known.
- A season or film that isn't out yet is Unpublished, as a book is, shown as "Not out yet". One marked want to watch then
  gets the release-day alert that already exists.
- What the user typed wins over TMDB, as with books.
- Films and TV form one family, so their series match each other by name but never match a book series.
- Until part 4, the release check skips film and TV series. Its author search would only fail on them.
- Book details, ISBN, Hardcover and creator checks go on ignoring films and TV.

### TMDB

- The user signs up for a free key and puts it in `.env` as `TMDB_TOKEN`. It is sent in a header, never in an address, and
  never logged. Without it, the search explains what to set up, and adding by hand still works.
- Lookups go through `cachedFetchJson`, with a fixture source for tests.
- **Credit is required:** a small Credits page, linked from the More menu, with TMDB's logo and its exact notice: "This
  product uses the TMDB API but is not endorsed or certified by TMDB."
- **Its data may not be kept for more than 6 months.** Films, shows and seasons are looked up again after 90 days. Cached
  answers are deleted when they expire. If lookups have failed for 6 months, the plot, poster and episode count that came
  from TMDB are cleared. Titles, years and everything the user entered stay, as the record of what was watched.
- Posters are shown from TMDB's own address and not copied.

### Table changes

One migration, adding columns only:

| Table | Column | For |
|---|---|---|
| `work` | `poster_url` | TMDB's poster, kept apart from the user's own cover, as Hardcover's is |
| `work` | `episode_count`, `episode_count_own` | episodes in a season, and whether the user typed it |
| `library_entry` | `last_episode` | the bookmark |

TMDB's numbers go in `external_id` as `tmdb_movie`, `tmdb_show` and `tmdb_season`: separate names because TMDB numbers each
kind separately. The stored statuses keep their names (`read` and so on); only the wording differs.

## Part 2: load viewing history

Built against the user's real files, whose layout is not known until they arrive. Netflix and Prime Video are expected to
give files. Peacock and Disney+ are unconfirmed, and included only if a usable file turns up.

1. The user uploads a file and picks their profile. Other profiles' rows are never stored, and nor is the file.
2. Rows are grouped into films and seasons, then matched at TMDB.
3. A review page, as for a scan: "Season 1, 9 of 10 episodes". Finished seasons suggest watched, partial ones watching. The
   bookmark is filled in only when the episode's number can be told from the file or its title.
4. Nothing is saved until the user ticks it. Things watched for a few minutes, where the file says so, start unticked.
5. Dates watched are kept. Something already in the library keeps its status, rating and notes; only missing dates are added.
   Loading the same file twice adds nothing.
6. Rows with no match can be searched from the row, as scans can.

Tests use invented rows. The user's files never go in the repository.

## Part 3: the switch

```
[ Books | Movies & TV | Both ]
```

1. It sits at the top of the sidebar, and in the top bar on a phone. It is remembered on each device, and starts on Both.
2. It applies to Now, Library, Series, Creators, Releases, search, and Tidy up with its count.
3. Add opens on the chosen side. Scan is hidden in Movies & TV.
4. A series holding both kinds shows on both sides. Podcasts show only in Both.
5. A link to a page always opens it, whichever side is chosen.
6. A search or list left empty by the switch says so: "2 matches in Books", with a link that switches.
7. Phone alerts, Export, Undo and backups ignore it.

## Part 4: new seasons and films

1. A followed show is checked at TMDB; a new season appears in Releases, the weekly summary and release-day alerts.
2. A followed series of films is checked through the TMDB collections its films belong to. **A long run of connected films is
   only partly covered:** a new film in a collection not yet represented has to be added by hand.
3. A followed show also updates its episode counts.

## Constraints

- Nothing about books changes, in data or behaviour. Existing tests pass unchanged, except where a test counts columns.
- No new packages.
- Each part works on its own when merged.

## Left to the builder

Component and file names; how the show form behaves on a phone; the wording of errors; how requests are batched. Part 1's plan
settles whether the season form shares code with the scan or Add pages.
