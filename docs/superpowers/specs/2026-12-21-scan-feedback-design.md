# Scan feedback and waiting scans — design

## Why

Scanning a book with a phone (2026-12-21, The Boy, the Mole, the Fox and the Horse) had two silent
waits: after picking the photo (the browser resizes it, with nothing on screen) and after pressing
Scan (one request runs the vision call, then provider lookups, then redirects to `/scan/:batchId`).
The user left mid-request; the scan finished server-side (billed, batch 6 staged with one
`needs_review` item) but nothing links back to an unreviewed photo scan, so the result looked lost.

## Goals

- Visible feedback during both waits.
- A scan the user left is always findable: listed on the Scan page and on Tidy up.
- A scan can be finished without adding everything, so it stops being "waiting".

## Non-goals / anti-goals

- Not making scans faster; not splitting the scan into background steps.
- Not listing SJPL imports (they have the Import page).
- Anti-goal: fake progress — the page must not claim steps it can't observe.

## Approaches

- **Chosen:** keep the single scan request; make its wait obvious and say the result will wait;
  add a "waiting scans" list and a way to finish a scan.
- Rejected: split the scan into stages the page polls (honest per-step progress, but a much larger
  change to the scan pipeline for a wait that is usually under a minute).

## Design

### A. Preparing the photo (`/scan`)

While the picked photo is being resized, a spinner and **Preparing photo…** show where the preview
goes; Scan stays disabled until the preview is ready.

### B. While a scan runs (`/scan`)

The small grey note is replaced by a prominent working state over the preview: a spinner,
**Reading the photo and looking up books…**, and below it **This can take up to a minute. You can
leave; the result will wait under Scans waiting for review.**

### C. Scans waiting for review

- A photo batch is **waiting** when any of its items is open: status `pending`, `needs_review` or
  `unresolved`. (`resolved`, `auto`, `duplicate` = added; `skipped` = set aside.)
- Section **Scans waiting for review** on the Scan page and on Tidy up, newest first. Each entry:
  the scan's date, up to three book titles read from the photo, and a link to `/scan/:batchId`.
  Hidden when there are none (on Tidy up it follows the page's existing section conventions,
  including the count badge: orange above 0, grey at 0).
- Tidy up's total (`tidyCount`) includes the number of waiting scans.
- Titles shown are those of the open items (builder's call, settled by controller).
- A scan whose only open items have no match stays waiting until Done — intended.
- Existing data: on the live library only batch 6 has open items (checked 2026-12-21), so no
  one-time sweep is needed.

### Done with this scan

- The review page gains **Done with this scan**: every open item in the batch becomes `skipped`.
  The scan then stops showing as waiting; its review page still opens from its URL.
- Set-aside items show on the review page in a **Set aside** group (after the existing groups) and
  can still be added; a set-aside item with no candidates shows without a checkbox.

## Left to the builder

Spinner implementation (a small component; none exists), exact layout, date format (match the
app's existing date display), where the waiting-scans query lives (next to `scanBatch` in
`app/lib/scan.server.ts` is natural).
