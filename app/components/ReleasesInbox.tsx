import { Bell } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Form, Link, useSubmit } from "react-router";
import { isNonEnglish } from "../lib/language";
import type { InboxCandidate, InboxGroup } from "../lib/releases.server";
import { addedLabel, alreadyHaveLabel, dismissedLabel } from "../lib/settled";
import { isWatching } from "../lib/media";
import { statusWord } from "../lib/status-label";
import { useRefreshWhile } from "../lib/use-refresh-while";
import { useSettled } from "../lib/use-settled";
import { AlreadyHave } from "./AlreadyHave";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { LookUpLink } from "./LookUpLink";
import { RowPlot } from "./RowPlot";
import { Select } from "./Select";
import { SettledLine } from "./SettledLine";

const OPEN_KEY = "releases:open-groups";

// False until the first client render has hydrated. A Releases mounting during hydration must
// render exactly what the server did (all collapsed), so it reads storage in an effect; one
// mounting later -- a client-side Back to this page -- reads it during render, so that
// <ScrollRestoration> restores against a page whose groups are already open.
let hydrated = false;

function readOpen(): Set<number> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((n): n is number => Number.isInteger(n)) : []);
  } catch {
    return new Set();
  }
}

function writeOpen(ids: number[]) {
  try {
    sessionStorage.setItem(OPEN_KEY, JSON.stringify(ids));
  } catch {
    // Storage unavailable: the page still works, it just forgets which groups were open.
  }
}

function GroupBlock({ group, looking, books, open, onOpenChange, onSettle }: {
  group: InboxGroup; looking: boolean; books: Record<number, number>; open: boolean; onOpenChange: (open: boolean) => void;
  /** A row is being dealt with; if it was the last, the group has to stay for its line. */
  onSettle: () => void;
}) {
  const submit = useSubmit();
  const { items, settle: settleRows } = useSettled(group.rows, (r) => String(r.id));
  const settle = (rows: InboxCandidate[], text: string) => {
    settleRows(rows, text);
    onSettle();
  };
  const ids = group.rows.map((r) => r.id);
  const [selectedRaw, setSelected] = useState<ReadonlySet<number>>(new Set());
  const selected = new Set([...selectedRaw].filter((id) => ids.includes(id)));
  if (selected.size !== selectedRaw.size) setSelected(selected);
  const checked = ids.filter((id) => selected.has(id)).length;
  const allChecked = ids.length > 0 && checked === ids.length;
  const toggle = (id: number) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  // The row whose "Already have it…" is open; one at a time.
  const [matching, setMatching] = useState<number | null>(null);
  const bulkId = `bulk-${group.followId}`;

  return (
    <section className="relative mb-6">
      {/* Outside <summary>: a link inside it is interactive content inside a button, which some
          screen readers flatten. Positioned on the header row so it is reachable while collapsed,
          and placed before <details> so Tab reaches it before an expanded group's rows. leading-5
          matches the text-sm summary's line height so the two sit on one baseline. */}
      <Link
        to={group.targetType === "creator" ? `/creators/${group.targetId}` : `/series/${group.targetId}`}
        aria-label={`Open ${group.targetName}`}
        className="absolute right-0 top-0 text-xs leading-5 font-medium text-orange-600 hover:underline dark:text-orange-400"
      >
        Open →
      </Link>
      {/* suppressHydrationWarning: a group opened natively before hydration differs in `open`; the
          adoption effect in ReleasesInbox reconciles state, so the dev-only warning is noise. */}
      <details data-follow-id={group.followId} suppressHydrationWarning open={open} onToggle={(e) => onOpenChange(e.currentTarget.open)}>
        <summary className="mb-2 cursor-pointer pr-16 text-sm font-semibold text-gray-900 dark:text-gray-100">
          <h2 className="inline">
            {group.targetName}{" "}
            <span className="font-normal text-gray-500 dark:text-gray-400">({group.rows.length})</span>
          </h2>
        </summary>

        {group.rows.length ? <Form
          method="post" id={bulkId} preventScrollReset className="mb-2 flex flex-wrap items-center gap-3"
          onSubmit={() => {
            const rows = group.rows.filter((r) => selected.has(r.id));
            settle(rows, dismissedLabel(rows.map((r) => r.title)));
          }}
        >
          <input type="hidden" name="intent" value="dismiss_selected" />
          <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
            <input
              type="checkbox"
              className="h-4 w-4 accent-orange-600"
              ref={(el) => { if (el) el.indeterminate = checked > 0 && !allChecked; }}
              checked={allChecked}
              onChange={() => setSelected(allChecked ? new Set() : new Set(ids))}
              aria-label={`Select all in ${group.targetName}`}
            />
            Select all
          </label>
          <Button type="submit" variant="secondary" size="sm" disabled={checked === 0}>
            {checked ? `Dismiss ${checked} selected` : "Dismiss selected"}
          </Button>
        </Form> : null}

        <ul className="space-y-2 text-sm">
          {items.map((i) => {
            if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} className="px-3" to={books[Number(i.key)] ? `/works/${books[Number(i.key)]}` : undefined} />;
            const r = i.row;
            return <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
            >
              <div className="min-w-0 flex-1 basis-72">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox" name="releaseId" value={r.id} form={bulkId}
                    className="h-4 w-4 accent-orange-600"
                    checked={selected.has(r.id)}
                    onChange={() => toggle(r.id)}
                    aria-label={`Select ${r.title}`}
                  />
                  <span>
                    <strong className="font-medium">{r.title}</strong>
                    {r.publicationDate ? ` (${r.publicationDate})` : ""}
                    {r.author ? ` · ${r.author}` : ""}
                    {" · "}{isWatching(r.mediaType) ? "TMDB" : r.provider}
                    {isNonEnglish(r.language) ? <> <Badge tone="neutral">{r.language}</Badge></> : null}
                    {" "}
                    <LookUpLink title={r.title} author={r.author} />
                  </span>
                </label>
                <div className="pl-6">
                  <RowPlot title={r.title} plot={r.plot} plotTags={r.plotTags} plotChecked={r.plotChecked} looking={looking} />
                </div>
              </div>

              <Form
                method="post"
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  const submitter = (e.nativeEvent as SubmitEvent).submitter;
                  if (!(submitter instanceof HTMLButtonElement)) return;
                  e.preventDefault();
                  if (submitter.value !== "add_elsewhere") settle([r], addedLabel(r.title));
                  // "Other series…" redirects to the book's page, which should open at the top, so
                  // only the in-page adds keep the scroll position.
                  submit(submitter, { method: "post", preventScrollReset: submitter.value !== "add_elsewhere" });
                }}
              >
                <input type="hidden" name="releaseId" value={r.id} />
                <Select name="status" defaultValue="want_to_read" aria-label={`Status for ${r.title}`}>
                  {["want_to_read", "in_progress", "read"].map((s) => <option key={s} value={s}>{statusWord(s, r.mediaType)}</option>)}
                </Select>
                {r.mediaType === "tv" ? (
                  // A season belongs to its show, so there is no series to choose.
                  <Button type="submit" name="intent" value="add" size="sm">Add</Button>
                ) : group.targetType === "creator" ? (
                  // A creator follow has no series to add to, so its add is the library-only one.
                  <Button type="submit" name="intent" value="add_library" size="sm">Add</Button>
                ) : (
                  <>
                    <Button type="submit" name="intent" value="add" size="sm">Add to series</Button>
                    <Button type="submit" name="intent" value="add_library" variant="secondary" size="sm">Library only</Button>
                  </>
                )}
                {r.mediaType === "tv" ? null : <Button type="submit" name="intent" value="add_elsewhere" variant="secondary" size="sm">Other series…</Button>}
                {isWatching(r.mediaType) ? null : (
                  <Button
                    type="button" variant="secondary" size="sm"
                    aria-expanded={matching === r.id} aria-controls={`have-${r.id}`}
                    onClick={() => setMatching(matching === r.id ? null : r.id)}
                  >
                    Already have it…
                  </Button>
                )}
              </Form>
              {matching === r.id ? <AlreadyHave id={`have-${r.id}`} releaseId={r.id} title={r.title} onChoose={(owned) => settle([r], alreadyHaveLabel(r.title, owned))} /> : null}
            </li>;
          })}
        </ul>
      </details>
    </section>
  );
}

/**
 * `looking` means plots are being looked up, so the page checks back while a row still waits for one. `books` holds the
 * library book each find just dealt with became. `empty` stands in for the usual message when there is nothing.
 */
export function ReleasesInbox({ groups, looking, books, empty }: {
  groups: InboxGroup[]; looking: boolean; books: Record<number, number>; empty?: ReactNode;
}) {
  const kept = useSettled(groups, (g) => String(g.followId));
  useRefreshWhile(looking && groups.some((g) => g.rows.some((r) => !r.plotChecked)));
  const groupIds = groups.map((g) => g.followId);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => (hydrated ? readOpen() : new Set()));
  const [scripted, setScripted] = useState(hydrated);
  useEffect(() => {
    if (hydrated) return;
    hydrated = true;
    // A group opened by a click before hydration is open in the DOM but unknown to state (no
    // onToggle was attached yet), so adopt it rather than let state and DOM disagree.
    const adopted = [...document.querySelectorAll<HTMLDetailsElement>("details[data-follow-id][open]")]
      .map((d) => Number(d.dataset.followId));
    setOpen(new Set([...readOpen(), ...adopted]));
    setScripted(true);
  }, []);
  useEffect(() => {
    if (scripted) writeOpen([...open].filter((id) => groupIds.includes(id)));
  }, [open, scripted, groupIds.join(",")]);
  const setGroupOpen = (id: number, isOpen: boolean) => setOpen((prev) => {
    if (prev.has(id) === isOpen) return prev;
    const next = new Set(prev);
    if (isOpen) next.add(id);
    else next.delete(id);
    return next;
  });
  return (
    <div>
      {scripted && groups.length > 0 ? (
        <div className="mb-3 flex gap-2">
          <Button
            type="button" variant="secondary" size="sm"
            disabled={groupIds.every((id) => open.has(id))}
            onClick={() => setOpen(new Set(groupIds))}
          >
            Expand all
          </Button>
          <Button
            type="button" variant="secondary" size="sm"
            disabled={!groupIds.some((id) => open.has(id))}
            onClick={() => setOpen(new Set())}
          >
            Collapse all
          </Button>
        </div>
      ) : null}
      {kept.items.map((i) => {
        const g = "row" in i ? i.row : { ...i.settled.rows[0], rows: [] };
        return (
          <GroupBlock
            key={g.followId} group={g} looking={looking} books={books}
            open={open.has(g.followId)} onOpenChange={(isOpen) => setGroupOpen(g.followId, isOpen)}
            onSettle={() => kept.settle([g], "")}
          />
        );
      })}
      {kept.items.length ? null : empty ?? (
        <EmptyState icon={Bell} message="Nothing to triage. Follow a series or an author, then check." className="mt-4" />
      )}
    </div>
  );
}
