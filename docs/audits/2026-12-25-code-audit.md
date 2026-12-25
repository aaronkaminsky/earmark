# Code and quality audit — 2026-12-25

A read-only pass over the code, tests, docs, backups, security, speed and accessibility. Pages were measured on a copy of a real library of 1,090 books, never the live one. The sizes below are as found; every finding has since been taken up in a PR.

## Headline

The code is in good shape: almost nothing unused, 1,763 unit tests, 74 browser tests, no open security alerts, and every page answered by the server in 0.16 seconds or less. The problems were at the edges: backups that reached back four days instead of fourteen, a Library page that never finished loading, unlimited password guesses, and browser tests that GitHub never ran.

## Findings

| # | Finding | Measured | PR |
|---|---|---|---|
| 1 | "14 daily" backups kept the newest 14 files, so a busy day pushed out older ones | 14 copies covered 4 days, plus 3 monthly | #142 |
| 2 | The Library page asked for every cover at once | Over 1,200 requests, 329 failed, unfinished after 12 seconds | #143 |
| 3 | `npm run bounce` called an app healthy when it answered, even if it couldn't open the library | | #142 |
| 4 | Wrong passwords were unlimited, and the login cookie wasn't limited to HTTPS | | #144 |
| 5 | GitHub ran no browser tests, ran the rest twice per PR, and on a Node version nothing here uses | 74 tests | #145 |
| 6 | No guide for people or agents changing the code | | this one |
| 7 | Some errors with a clear reason showed only a general failure page | | #142 |
| 8 | Every page had the same title; search boxes had no labels; some text was too faint | | #143 |
| 9 | README and roadmap out of date | | this one |
| 10 | The Library page drew every row | 24,488 elements, about 2.1 seconds on a slowed-down phone | #143 |
| 11 | Expired lookups were never deleted | 1,248 of 2,240 removed on a copy | #142 |
| 12 | Tests sat through real pauses between requests | 33 seconds in the slowest file | #145 |
| 13 | The series page is two very large files | 913 and 842 lines | follows |
| 14 | Smaller: missing pages answered as errors, an untested step in merging creators, fonts fetched from Google | | #142, #143 |

## Checked and fine

- **Merge and delete code:** 70 statements were removed one at a time and the tests caught 66. One of the other four is now tested; the other three only tidy up what the database's own rules also clear.
- **Backups:** the newest copy passed its integrity check.
- **Unused code:** two functions used only by tests, and a few unused imports.

## Noted, not planned

- Some buttons on the series page are small for a thumb, 16 to 20 pixels.
- 24 packages have newer versions. None has an open alert.
- The finished one-off scripts in `scripts/` could move to a folder of their own.
