# Release checks and phone notifications — design

## Why

The app exists so its user stops missing new books in series they follow. Today a release check
runs only when someone opens the Now page: between 2026-11-20 and 2026-12-22 that was 8 days, with a
12-day gap. The user wants their phone to tell them, without opening the app.

## What the user decided

- Two kinds of notification: a **weekly summary** of new finds and a **release-day alert**.
- A daily scheduled script on the Mac, not a timer inside the app.
- ntfy as the push service.
- Shown to the user and not objected to: English-language finds only; alerts for want-to-read books
  marked Unpublished; Sunday-morning summary, skipped when empty; the three date fixes under
  "Release dates".

Everything marked *(my call)* below was filled in while writing and is open to correction.

## Goals

- A week's new finds reach the phone even if the app was never opened or running.
- A want-to-read book with a known release date produces one alert, on that day.
- A broken schedule or push is visible on the Now page, like a broken backup.

## Non-goals

- Hosting, HTTPS, or push from the app itself (separate roadmap item).
- Running the script inside the Docker image, which has no `scripts/` or `tsx` (goes with hosting).
- Email, notification settings in the UI, movie/TV releases, links from a notification into the app
  (the phone can't reach the laptop from outside anyway).

## What would make this a failure

- Noise: foreign editions, backlist finds, repeats, or an empty "nothing new" message.
- A false "out today" from a placeholder date.
- Silence that looks like "no new books" when the job is broken.

## Approaches

- **A. Daily launchd script (chosen).** Same shape as the nightly backup. Works with the app stopped;
  runs on wake if the Mac was asleep; portable to a server's scheduler.
- **B. Timer inside the app.** Nothing to install, but silent whenever the app is stopped.
- **Push service:** ntfy (chosen: free, open source, self-hostable) or Pushover (private per account,
  $4.99 once per platform). On ntfy's free tier the topic name works as a password, so it must be
  long and random. Either service sees the book titles.

## Design

### The daily run

`scripts/notify.ts`, a thin wrapper like `scripts/backup-db.ts` around `app/lib/notify.server.ts`,
run as `npm run notify`. In order:

1. Wait for the network, up to 5 minutes, since launchd may start the job the moment the Mac wakes
   *(my call)*.
2. Check follows. Normally those not checked for 7 days, as now. On a summary day, everything not
   checked in the last 24 hours, so the summary is current *(my call)*. `runReleaseCheck` takes the
   threshold as an option. Skip this step if a check is already running.
3. Run `checkUnpublished` directly when step 2 didn't run a check. Do not start a release check with
   nothing to check: its empty `job_run` row would hide the last real run's failures on Now.
4. Send release-day alerts.
5. Send the weekly summary if due.
6. Record a `job_run` row of type `notify`, `done` or `failed`, and print one log line.

A failure in 2 or 3 doesn't stop 4 and 5. A failed send makes the run `failed`. The script opens the
database with `getDb()`, so like an app start it applies pending migrations *(my call)*.

### Weekly summary

- **Due** when no summary has succeeded since the most recent Sunday began, local time. A Mac that was
  off on Sunday sends it on the next run. The first run ever sends one immediately *(my call)*.
- **Contains** releases with `state = 'new'`, `origin = 'sweep'`, English or unknown language (reuse
  `ENGLISH_OR_UNKNOWN`), and an id above the highest one covered by the last successful summary. The
  same book found through two follows appears once (by `match_key`).
- **Also contains**, in the first summary of a calendar year (or the first ever), want-to-read
  Unpublished books expected that year with no release date, as a prompt to add one *(my call)*.
- **Nothing to say:** send nothing, but record the summary as handled.
- The high-water release id and the summary time are stored in the `notify` row's `summary` JSON,
  written only after a successful send, so a failure is retried the next day.

```
3 new books in what you follow
Crocodile, Vol. 1 · Dungeon Crawler Carl (2027)
The Judgement of Needles · <series> (May 4, 2027)
<title> · <author> (2026)
```

The second part is the followed series or creator. At most 10 books, then "and N more in Releases"
*(my call)*.

### Release-day alert

One notification per book: title "Out today", or "Out now" if the date is already past; body
"*title* · *author*". Sent when all of these hold:

- the book is `want_to_read` and no longer Unpublished, with `published_notice_at` still set;
- `release_date` is today or within the past 14 days, so a sleeping Mac or a failed send doesn't lose
  it but an old date never fires *(my call)*;
- `release_alerted_at` is null. It is set after a successful send.

This reads stored state rather than `checkUnpublished`'s return value, because opening the app can run
that check first. Marking a book Unpublished again clears `release_alerted_at`.

### Release dates

Migration 0024 adds two nullable text columns to `work`: `release_date` (YYYY-MM-DD) and
`release_alerted_at`.

**Where dates come from**

- `checkUnpublished` stores Hardcover's full date.
- Adding a release or a missing series book copies its full date.
- The routine check of a followed series, which already loads every member's date, copies future dates
  onto linked want-to-read books *(my call: covers books added by search or scan)*.
- The user types one on the book page.

Any future date also sets `unpublished` and the year. This fixes books due later in the current year,
which are not flagged today.

**Rules**

- A Hardcover date of January 1 is a placeholder: use the year, never store the date. A January 1 the
  user types is kept.
- A full Hardcover date replaces the stored one. With no full date, a Hardcover year later than the stored
  date's year drops it, typed or not, and the year is used; otherwise the stored date stays (user, after merge).
- `checkUnpublished` publishes a book when its effective date arrives. With only a year it still waits
  until that year is over; that never sends an alert.
- When two works merge and the kept one is Unpublished with no date, it takes the other's.

**Book page:** Details gets a "Release date" date input, shown when Unpublished is ticked or a date is
set. Saving a date sets the year from it. The page and Tidy's waiting list say
"Unpublished · expected May 4, 2027" when the date is known.

### Settings

| Variable | Meaning |
|---|---|
| `NTFY_TOPIC` | Turns notifications on. Long and random; treat as a password. |
| `NTFY_SERVER` | Defaults to `https://ntfy.sh`. |
| `NTFY_TOKEN` | Optional, for a server that needs a login. |

Neither topic nor token may appear in logs, `job_run`, or errors shown in the app. With no topic, the
script still checks and sends nothing. `npm run notify -- --test` sends one test message only.

### Schedule

`scripts/install-notify-agent.sh`, modelled on `install-backup-agent.sh` with the same `--print` and
`--uninstall`: label `com.earmark.notify`, daily at 09:00, log at `data/notify.log`, wrapped in
`caffeinate -i` so the Mac doesn't sleep mid-run. It is a separate script so the working backup
installer stays untouched *(my call)*. The user runs it once after merge.

### When it breaks

When `NTFY_TOPIC` is set, Now shows a notice in the style of `BackupNotice` if the last `notify` run
failed, or none has succeeded in 48 hours (including never). It names `data/notify.log`.

## Testing

Unit tests with a fixed clock and a stubbed send; no test contacts ntfy. The cases that matter:

- foreign, backlist, dismissed and already-summarised releases stay out of a summary that also has a
  book that belongs in it;
- a failed send is retried next run and a successful one never repeats, for both kinds;
- a missed Sunday sends on Monday, and only once;
- the app publishing a book before the script runs still produces the alert;
- January 1 from Hardcover never alerts, while a typed January 1 does;
- a book due later this year becomes Unpublished with its date;
- the topic is absent from a failed run's log line and `job_run` row.

## Documentation

README (a Notifications section and the settings table), `.env.example`, and ROADMAP.

## Left to the builder

Module layout within `app/lib`, exact message wording beyond the examples, and styling of the date
input and notice, following the existing ones.
