# Add a book by hand, plus three small items — design

Date: 2026-12-20. Approved by the user (with an ISBN field added to the hand form).

## Why

The goal is a library that matches reality. Some books aren't in any source (Black Science Vol. 5; Hellblazer reprint Vols. 6, 10, 18), junk records are hard to judge without knowing where they came from, and two release-row details slow triage.

## Designs (one sensible way each; approaches considered are noted)

1. **Add a book by hand** — on the Add page, a "Can't find it? Add it by hand" form: title (required), author(s) (comma-separated), year, ISBN, status, optional series (an existing book series) with number. Creates the work with no external link; an ISBN that matches an existing edition opens that book instead of creating a duplicate; an invalid ISBN is refused with a message. A title match does not merge (PR #103's lesson: same title, different book). Considered: a provider-like "manual" external id (rejected: pollutes identity links).
2. **"Added … from …" on the book page** — derived, not stored: the library entry's date, and the earliest of: an import batch (`sjpl` → "the library import", `photo` → "a photo scan"); an added release row whose key matches the book ("following <series or creator>"); no external link at all → "by hand"; otherwise date only. The "Editions & history" section is hidden when it has nothing to list. Considered: storing an origin column going forward (rejected for now: derived covers 650+ imported books and the release adds).
3. **"Look up ↗"** — the release row's gray magnifier becomes a visible text link with the same search.
4. **"Add" on creator releases** — rows in a creator follow's group show "Add" (the library-only add) and "Other series…"; series follows keep all three buttons.
