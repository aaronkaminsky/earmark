import { Bell, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Form, Link, redirect, useLoaderData, useSubmit } from "react-router";
import type { Route } from "./+types/_app.releases";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { isNonEnglish } from "../lib/language";
import {
  addReleaseToLibrary, dismissReleases, lastReleaseCheckAt, listInboxCandidates, runReleaseCheck,
} from "../lib/releases.server";
import type { InboxCandidate } from "../lib/releases.server";
import type { LibraryStatus } from "../lib/import.server";
import { getProviders, getSeriesSource } from "../providers/index.server";

type InboxGroup = {
  followId: number; targetType: "series" | "creator"; targetId: number;
  targetName: string; rows: InboxCandidate[];
};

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

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const all = listInboxCandidates(db);
  const showAll = new URL(request.url).searchParams.get("lang") === "all";
  const foreign = all.filter((r) => isNonEnglish(r.language));
  const visible = showAll ? all : all.filter((r) => !isNonEnglish(r.language));

  const byFollow = new Map<number, InboxGroup>();
  for (const r of visible) {
    if (!byFollow.has(r.followId)) {
      byFollow.set(r.followId, {
        followId: r.followId, targetType: r.targetType, targetId: r.targetId,
        targetName: r.targetName, rows: [],
      });
    }
    byFollow.get(r.followId)!.rows.push(r);
  }
  const groups = [...byFollow.values()].sort(
    (a, b) => b.rows.length - a.rows.length || a.targetName.localeCompare(b.targetName),
  );

  return { groups, hiddenCount: foreign.length, showAll, lastCheckedAt: lastReleaseCheckAt(db) };
}

// Narrower than addReleaseToLibrary accepts: a candidate that just arrived cannot sensibly be
// "abandoned" or "excluded". The creator backlist offers the full vocabulary, because a backlist
// is retrospective -- the same way SCAN_STATUSES narrows this vocabulary for a different context.
const ADD_STATUSES = ["want_to_read", "in_progress", "read"] as const;

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const lang = new URL(request.url).searchParams.get("lang");
  const redirectTarget = lang === "all" ? "/releases?lang=all" : "/releases";

  if (intent === "check") {
    await runReleaseCheck(db, getProviders(db), { seriesSource: getSeriesSource(db) });
    return redirect(redirectTarget);
  }

  if (intent === "dismiss_selected") {
    const ids = form.getAll("releaseId").map((v) => Number(v));
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new Response("bad release", { status: 400 });
    if (ids.length) dismissReleases(db, ids);
    return redirect(redirectTarget);
  }

  const releaseId = Number(form.get("releaseId"));
  if (!Number.isInteger(releaseId) || releaseId <= 0) throw new Response("bad release", { status: 400 });

  if (intent === "add" || intent === "add_library" || intent === "add_elsewhere") {
    const status = String(form.get("status"));
    if (!(ADD_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    // Only `add` links the surfacing series; `add_library` and `add_elsewhere` do not.
    const linkSeries = intent === "add";
    let workId: number;
    try {
      workId = addReleaseToLibrary(db, releaseId, { status: status as LibraryStatus, linkSeries });
    } catch {
      throw new Response("release not found", { status: 404 });
    }
    return redirect(intent === "add_elsewhere" ? `/works/${workId}` : redirectTarget);
  }

  throw new Response("bad intent", { status: 400 });
}

function GroupBlock({ group, open, onOpenChange }: {
  group: InboxGroup; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const submit = useSubmit();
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
          adoption effect in Releases reconciles state, so the dev-only warning is noise. */}
      <details data-follow-id={group.followId} suppressHydrationWarning open={open} onToggle={(e) => onOpenChange(e.currentTarget.open)}>
        <summary className="mb-2 cursor-pointer pr-16 text-sm font-semibold text-gray-900 dark:text-gray-100">
          <h2 className="inline">
            {group.targetName}{" "}
            <span className="font-normal text-gray-500 dark:text-gray-400">({group.rows.length})</span>
          </h2>
        </summary>

        <Form method="post" id={bulkId} preventScrollReset className="mb-2 flex flex-wrap items-center gap-3">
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
        </Form>

        <ul className="space-y-2 text-sm">
          {group.rows.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
            >
              <label className="flex flex-1 items-center gap-2">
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
                  {" · "}{r.provider}
                  {isNonEnglish(r.language) ? <> <Badge tone="neutral">{r.language}</Badge></> : null}
                  {" "}
                  <a
                    href={`https://www.google.com/search?q=${encodeURIComponent(`${r.title} ${r.author ?? ""}`.trim())}`}
                    target="_blank" rel="noreferrer"
                    className="text-gray-400 hover:text-orange-600 dark:hover:text-orange-400"
                    aria-label={`Search the web for ${r.title}`}
                  >
                    <Search className="inline h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </span>
              </label>

              <Form
                method="post"
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  const submitter = (e.nativeEvent as SubmitEvent).submitter;
                  if (!(submitter instanceof HTMLButtonElement)) return;
                  e.preventDefault();
                  // "Other series…" redirects to the book's page, which should open at the top, so
                  // only the in-page adds keep the scroll position.
                  submit(submitter, { method: "post", preventScrollReset: submitter.value !== "add_elsewhere" });
                }}
              >
                <input type="hidden" name="releaseId" value={r.id} />
                <Select name="status" defaultValue="want_to_read" aria-label={`Status for ${r.title}`}>
                  <option value="want_to_read">want to read</option>
                  <option value="in_progress">in progress</option>
                  <option value="read">read</option>
                </Select>
                <Button type="submit" name="intent" value="add" size="sm">Add to series</Button>
                <Button type="submit" name="intent" value="add_library" variant="secondary" size="sm">Library only</Button>
                <Button type="submit" name="intent" value="add_elsewhere" variant="secondary" size="sm">Other series…</Button>
              </Form>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

export default function Releases() {
  const { groups, hiddenCount, showAll, lastCheckedAt } = useLoaderData<typeof loader>();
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
      <PageHeader
        title="Releases"
        action={
          <Form method="post" className="flex items-center gap-2">
            <input type="hidden" name="intent" value="check" />
            <Button type="submit" variant="secondary">Check for new releases</Button>
            <span className="text-xs text-gray-500 dark:text-gray-400">
              {lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}
            </span>
          </Form>
        }
      />
      {hiddenCount > 0 ? (
        <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
          {showAll ? (
            <>
              Showing {hiddenCount} non-English {hiddenCount === 1 ? "release" : "releases"}.{" "}
              <Link to="/releases" className="font-medium text-orange-600 hover:underline dark:text-orange-400">Hide</Link>
            </>
          ) : (
            <>
              {hiddenCount} non-English {hiddenCount === 1 ? "release" : "releases"} hidden.{" "}
              <Link to="/releases?lang=all" className="font-medium text-orange-600 hover:underline dark:text-orange-400">Show all</Link>
            </>
          )}
        </p>
      ) : null}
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
      {groups.map((g) => (
        <GroupBlock
          key={g.followId} group={g}
          open={open.has(g.followId)} onOpenChange={(isOpen) => setGroupOpen(g.followId, isOpen)}
        />
      ))}
      {groups.length === 0 ? (
        <EmptyState icon={Bell} message="Nothing to triage. Follow a series or an author, then check." className="mt-4" />
      ) : null}
    </div>
  );
}
