# Work page Details layout — design

## Why

The collection override (PR #116) put "Use Hardcover's answer" as a full-size secondary button on
its own row under Save, detached from the checkbox it resets, and "(Hardcover says so)" floats in
the same wrapped row as every field. The panel looks messy and it's unclear what the button acts on.

## Approaches

- A. Inline link after the checkbox in today's single wrapped row — smallest, but on a phone the
  row wraps unpredictably and the link can land away from its checkbox.
- **B. (chosen by the user)** Text fields on one row; each checkbox on its own line with its grey
  note directly under it; Save at the end.

## Design

- Row 1: Title, Type, First published (as today).
- Then, stacked: `Unpublished` checkbox; `Collection of stories` checkbox.
- Under the collection checkbox, a grey note (text-sm, muted, indented to align with the label text):
  - answer unset and Hardcover says yes: `Hardcover says so.`
  - your answer differs from Hardcover's: `You set this. Hardcover says it is one` (Hardcover yes) or
    `You set this. Hardcover says it isn't one` (Hardcover no), then ` · ` and a small link-style
    button `Use Hardcover's answer`.
  - otherwise: no note.
- The reset stays its own one-click action (intent `reset_collection`), independent of Save. It is a
  `<button form="…">` tied to a separate hidden form outside the Details form, so it can sit inside
  the note without nesting forms or submitting the Details fields.
- Save at the end, after the checkboxes.
- No data or behaviour changes besides layout and copy.

## Left to the builder

Exact spacing/classes, matching the page's existing link styling for the reset.
