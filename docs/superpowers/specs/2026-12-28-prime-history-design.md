# Prime Video history

Approved 2026-12-28. Follows `2026-12-27-netflix-history-design.md`: whatever isn't mentioned here works as it does for Netflix.

## Why

To have what was watched on Prime Video in the library too, without typing it in, and without redoing the Netflix review.

## Approaches

1. **Reuse the Netflix review with a reader for Prime's file (chosen).** The piles, matching, choices and Undo are already there.
2. A separate importer. Two of everything to keep in step.
3. Convert the file to Netflix's layout by hand. Prime gives no episode numbers, so stopping points would be lost.

## The file

`Viewing History.csv` from an Amazon data request. One row per playback, with a title, when it started (UTC), seconds viewed, the
kind of material and the kind of stream.

- Kept: on-demand rows with a title that aren't promos, trailers or shorts. Under 5 minutes in all of a film or an episode doesn't count.
- Not used: `Watch Events.csv`, which mostly repeats it, and the watchlist. Viewing deleted at Prime has no title.
- The browser reads the file and sends titles, days and seconds. Location, device and address columns never leave it.

## Titles

An episode is "Episode-Show - Season 1", with the season worded several ways or missing. Episode and show names can hold hyphens too, so
the title is split where what follows is shared by the most other titles, then where the show's name is longest. Without a
season, a show is taken only if two titles share it. A title said twice ("Fog-Fog") is a film.

## Where it stopped

Prime names episodes and doesn't number them. When a show is matched, the names of the episodes in its watched seasons are asked for at
TMDB, and the watched ones get their numbers. One that isn't found still counts, but no stopping point is claimed from it. The
numbers are TMDB's, so they go when the match does.

## Review

At `/import/prime`, apart from Netflix's at `/import/netflix`. Loading one never changes the other. Prime doesn't say whose viewing it was,
so there is no profile to choose and no "Also on another profile".

Something in the library keeps its status, rating and notes, and one marked Watched gains the dates if its own came from viewing history.
One that isn't marked Watched says so in the review, with **Mark it watched** for the user to press. This works for Netflix too.

## Left out

The watchlist, live sport and channels, and any change to the database's tables.
