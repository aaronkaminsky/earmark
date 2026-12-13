# Data gaps by media type — design

Date: 2026-12-13. Resolves the ROADMAP item "Decide which fields each media type expects", raised by the user 2026-12-12. A small change; this is the short design.

## Why

Tidy up's data gaps treat every work like a book. Measured 2026-12-13 on the real library (1,067 books, 11 movies, 1 TV show):

- Every movie and the TV show lack creators, so they are 12 of the 13 "Books with no creators".
- They are 8 of the 15 "Books with no year", under a label that calls them books.

The user's decisions:

- For movies and TV, a director or lead actor is nice to have, not a gap to chase. They will never follow or search by a person for those media.
- A missing year *is* a gap for movies and TV. The user wants to fill those in.
- What matters for movies and TV later is following series (all seasons of a show, every MCU movie). That belongs to the existing ROADMAP item "Release detection for movie/TV series", not to this change.

## Goals

- **Which media types expect creators: books only.** One shared rule, used by Tidy up and the book page, so the two cannot disagree.
- **Tidy up, "Books with no creators":** lists books only. The title stays, and is now accurate.
- **Tidy up, no-year list:** still lists every media type. The title becomes "No year", and a non-book row shows a small type tag ("Movie", "TV", "Podcast").
- **Series links with no position:** unchanged; it already covers every media type, which suits MCU order and seasons.
- **The Tidy up count** (page and nav badge, `tidyCount`) follows the lists, so it drops by the 12.
- **Book page:** for a work whose type does not expect creators, "No creators" shows as plain gray text instead of the amber gap hint, in both places it appears (the byline and the Creators section summary). "No year" stays a gap hint for every type.

## Non-goals

- Director, cast or host roles. The role list stays as it is until one is wanted.
- Looking up movie or TV data (for example TMDB), and following movie or TV series.
- Changing the stored Ignores. A "no creators" Ignore already recorded on a movie simply stops mattering.

## Approaches

1. **A shared rule (chosen).** A small client-safe helper says which media types expect creators. The Tidy query filters on it and the book page reads it. One place to change if podcasts or TV ever do need creators.
2. **Edit each place separately.** A `media_type = 'book'` condition in the SQL and a separate check on the book page. Fewer lines, but the two can drift, which is exactly the disagreement this change removes.

Approach 1 was presented to the user and approved 2026-12-13.

## Left to the builder

- The helper's name and module. It must be client-safe (not `.server.ts`), like `app/lib/roles.ts`, because the book page renders it.
- How the SQL takes the list: a bound parameter list or a constant built from the helper, never string-interpolated user input.
- The tag's exact styling, within the Paper palette (gray only) and WCAG AA.

## Tests that pin it

- Tidy: a movie with no creators is absent from `noCreators`, and a book with none is present. A movie with no year is present in `noYear` with its media type. `tidyCount` excludes the movie's creator gap.
- Tidy page: the no-year list is titled "No year" and tags a movie row "Movie" but gives a book row no tag.
- Book page: a movie with no creators renders "No creators" without the gap style; a book with none keeps it.
