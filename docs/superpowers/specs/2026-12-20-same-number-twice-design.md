# Same number twice — design

Date: 2026-12-20. Source: audit 2026-12-14 item 2. Approved by the user as the small version.

## Why

Two books at one number in a series is usually a duplicate, a misfile, or an issue posing as a volume. Tidy's duplicate check compares titles and identities, so different titles at one number never meet. The audit found 7 such series; after the 2026-12-19/20 data fixes there are none, so the list's job is to catch new ones from imports and adds.

## Approaches

- **Small (chosen):** a Tidy data-gap list with links and Ignore; fixes use existing tools (series page Set number, book page Merge).
- Full: inline Merge / Remove / Set number plus marks on the series page — about three times the work for a usually empty list.
- Skip: fix by hand only.

## Design

- **What counts:** two or more books in one series with the same `position` and the same kind group (`kind` NULL counts as `main`). Any series, followed or not.
- **Tidy:** a "Same number twice" list in Data gaps, one row per clash: series name and number linking to the series page, then each book linking to its page, and Ignore.
- **Ignore:** records every book of that clash (gap kind `same_number`, per series). The clash stays hidden until a book not covered by the ignore joins it.
- **Counts toward** the Data gaps count and the Tidy badge, like the other gap lists.

## Not doing

Inline fixes; marks on the series page; checking across different kinds (a side story sharing a main book's number is fine).
