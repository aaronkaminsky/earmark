import { eq } from "drizzle-orm";
import { Library, ShoppingCart } from "lucide-react";
import { data, Form, Link, redirect, useLoaderData, useSearchParams } from "react-router";
import { LibraryMaintenance } from "../components/LibraryMaintenance";
import type { Route } from "./+types/_app.works.$id";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { CoverThumb } from "../components/CoverThumb";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { Textarea } from "../components/Textarea";
import { getDb } from "../db/client.server";
import { consumptionEvent, creator, edition, libraryEntry, series, seriesWork, work, workCreator } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { deleteWork, mergeWorks, upsertLibraryEntry } from "../lib/catalog.server";
import { addCreatorToWork, creatorsNotOnWork, removeCreatorFromWork, setWorkCreatorRole } from "../lib/creators.server";
import type { MergeCandidate } from "../lib/merge-entries";
import { isLibraryStatus, LIBRARY_STATUSES } from "../lib/library-status";
import { isWorkCreatorRole, WORK_CREATOR_ROLES } from "../lib/roles";
import { searchLibrary } from "../lib/search.server";
import { addWorkToSeries, seriesNotContainingWork } from "../lib/series.server";
import { mergePreview, workSnapshot } from "../lib/work-maintenance.server";

const MEDIA_TYPES = ["book", "movie", "tv", "podcast"] as const;

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const id = Number(params.id);
  const [w] = db.select().from(work).where(eq(work.id, id)).all();
  if (!w) throw new Response("not found", { status: 404 });
  const creators = db.select({ id: creator.id, name: creator.name, role: workCreator.role })
    .from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, id)).all();
  const seriesRows = db.select({ id: series.id, name: series.name, position: seriesWork.position })
    .from(seriesWork).innerJoin(series, eq(series.id, seriesWork.seriesId))
    .where(eq(seriesWork.workId, id)).all();
  const editions = db.select().from(edition).where(eq(edition.workId, id)).all();
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all();
  const events = db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, id)).all();
  const url = new URL(request.url);
  const seriesQ = url.searchParams.get("seriesQ")?.trim() ?? "";
  const addableSeries = seriesNotContainingWork(db, id, w.mediaType, seriesQ);
  const creatorQ = url.searchParams.get("creatorQ")?.trim() ?? "";
  const mergeQ = url.searchParams.get("mergeQ")?.trim() ?? "";
  const mergeResults: MergeCandidate[] = mergeQ.length >= 2
    ? searchLibrary(db, { q: mergeQ }).filter((r) => r.workId !== id).slice(0, 10)
      .map((r) => ({ workId: r.workId, title: r.title, authors: r.authors, status: r.status }))
    : [];
  const mergeWith = Number(url.searchParams.get("mergeWith"));
  const preview = Number.isInteger(mergeWith) && mergeWith > 0 ? mergePreview(db, id, mergeWith) : null;
  return {
    w, creators, seriesRows, editions, entry: entry ?? null, events, addableSeries, seriesQ,
    addableCreators: creatorsNotOnWork(db, id, creatorQ),
    creatorQ,
    snapshot: workSnapshot(db, id)!,
    mergeQ,
    mergeResults,
    mergePreview: preview,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));

  if (intent === "edit_work") {
    const title = String(form.get("title") ?? "").trim();
    if (!title) throw new Response("bad title", { status: 400 });
    const rawMediaType = String(form.get("mediaType"));
    if (!MEDIA_TYPES.includes(rawMediaType as (typeof MEDIA_TYPES)[number])) {
      throw new Response("bad media type", { status: 400 });
    }
    const rawYear = form.get("firstPublicationYear");
    let firstPublicationYear: number | null = null;
    if (rawYear !== null && rawYear !== "") {
      const n = Number(rawYear);
      if (!Number.isInteger(n)) throw new Response("bad publication year", { status: 400 });
      firstPublicationYear = n;
    }
    getDb().update(work).set({
      title,
      mediaType: rawMediaType as (typeof MEDIA_TYPES)[number],
      firstPublicationYear,
    }).where(eq(work.id, Number(params.id))).run();
    return null;
  }

  if (intent === "add_to_series") {
    const seriesId = Number(form.get("seriesId"));
    if (!Number.isInteger(seriesId) || seriesId <= 0) throw new Response("bad series", { status: 400 });
    const rawPosition = form.get("position");
    let position: number | null = null;
    if (rawPosition !== null && rawPosition !== "") {
      const n = Number(rawPosition);
      if (!Number.isFinite(n)) throw new Response("bad position", { status: 400 });
      position = n;
    }
    const db = getDb();
    const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    const [target] = db.select().from(work).where(eq(work.id, Number(params.id))).all();
    if (!target) throw new Response("work not found", { status: 404 });
    if (target.mediaType !== s.mediaType) {
      throw new Response("work is a different media type to this series", { status: 400 });
    }
    addWorkToSeries(db, seriesId, Number(params.id), position);
    return null;
  }

  if (intent === "add_creator") {
    const db = getDb();
    const id = Number(params.id);
    const role = String(form.get("role") ?? "");
    if (!isWorkCreatorRole(role)) throw new Response("bad role", { status: 400 });
    try {
      addCreatorToWork(db, id, String(form.get("name") ?? ""), role);
    } catch (e) {
      const message = e instanceof Error ? e.message : "add failed";
      throw new Response(message, { status: message === "work not found" ? 404 : 400 });
    }
    return redirect(`/works/${id}`);
  }

  if (intent === "remove_creator" || intent === "set_creator_role") {
    const db = getDb();
    const id = Number(params.id);
    const creatorId = Number(form.get("creatorId"));
    if (!Number.isInteger(creatorId) || creatorId <= 0) {
      throw new Response("bad creator", { status: 400 });
    }
    try {
      if (intent === "remove_creator") {
        removeCreatorFromWork(db, id, creatorId, String(form.get("role") ?? ""));
      } else {
        const role = String(form.get("role") ?? "");
        if (!isWorkCreatorRole(role)) throw new Response("bad role", { status: 400 });
        setWorkCreatorRole(db, id, creatorId, String(form.get("fromRole") ?? ""), role);
      }
    } catch (e) {
      if (e instanceof Response) throw e;
      if (e instanceof Error && e.message === "credit not found") {
        throw new Response("credit not found", { status: 404 });
      }
      throw e;
    }
    return redirect(`/works/${id}`);
  }

  if (intent === "remove_work") {
    const db = getDb();
    const id = Number(params.id);
    const snap = workSnapshot(db, id);
    if (!snap) throw new Response("work not found", { status: 404 });
    if (snap.eventCount > 0 && form.get("confirmHistory") !== "1") {
      throw new Response("Tick the confirmation to delete read history", { status: 400 });
    }
    deleteWork(db, id);
    return redirect(`/?removed=${encodeURIComponent(snap.title)}`);
  }

  if (intent === "merge_work") {
    const db = getDb();
    const id = Number(params.id);
    const keepId = Number(form.get("keepId"));
    const otherId = Number(form.get("otherId"));
    if (!Number.isInteger(keepId) || keepId <= 0 || !Number.isInteger(otherId) || otherId <= 0) {
      throw new Response("bad work", { status: 400 });
    }
    if (keepId === otherId) throw new Response("can't merge a book into itself", { status: 400 });
    if (keepId !== id && otherId !== id) throw new Response("the merge must include this book", { status: 400 });
    const [kept] = db.select().from(work).where(eq(work.id, keepId)).all();
    const [other] = db.select().from(work).where(eq(work.id, otherId)).all();
    if (!kept || !other) throw new Response("work not found", { status: 400 });
    mergeWorks(db, keepId, otherId);
    return redirect(`/works/${keepId}?merged=${encodeURIComponent(other.title)}`);
  }

  // Single-field saves from the book page. Each writes only its own field, and a bad input is
  // returned rather than thrown so a fetcher shows it instead of hitting the error boundary.
  const id = Number(params.id);
  if (intent === "set_status") {
    const status = String(form.get("status"));
    if (!isLibraryStatus(status)) return data({ error: "That isn't a status." }, { status: 400 });
    upsertLibraryEntry(getDb(), id, { status, statusOverridden: true });
    return { ok: true as const };
  }

  if (intent === "set_rating" || intent === "set_notes") {
    const db = getDb();
    // library_entry.status defaults to "read", so creating an entry here would mark the book read.
    const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all();
    if (!entry) return data({ error: "Choose a status first." }, { status: 400 });
    if (intent === "set_notes") {
      upsertLibraryEntry(db, id, { notes: String(form.get("notes") ?? "").trim() || null });
      return { ok: true as const };
    }
    const raw = String(form.get("rating") ?? "");
    let rating: number | null = null;
    if (raw !== "") {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 5) return data({ error: "Ratings are 1 to 5 stars." }, { status: 400 });
      rating = n;
    }
    upsertLibraryEntry(db, id, { rating });
    return { ok: true as const };
  }

  throw new Response("bad intent", { status: 400 });
}

export default function WorkPage() {
  const { w, creators, seriesRows, editions, entry, events, addableSeries, seriesQ, addableCreators, creatorQ, snapshot, mergeQ, mergeResults, mergePreview } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const merged = sp.get("merged");
  const coverUrl = editions.find((e) => e.coverUrl)?.coverUrl ?? null;
  // Title plus one creator: enough to disambiguate in a catalogue search without over-
  // constraining it, and SJPL has no public API so this is a plain keyword query.
  const borrowQuery = [w.title, creators[0]?.name].filter(Boolean).join(" ");
  return (
    <div>
      <PageHeader title={w.title} />
      {merged ? (
        <p role="status" className="mb-4 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800 dark:bg-green-950 dark:text-green-200">
          Merged "{merged}" into this book.
        </p>
      ) : null}
      <div className="mb-6 flex flex-wrap gap-4">
        <CoverThumb coverUrl={coverUrl} mediaType={w.mediaType} size="lg" />
        <div className="flex-1 space-y-2 text-sm">
          <p className="text-gray-600 dark:text-gray-400">{w.mediaType}
            {w.firstPublicationYear ? ` · ${w.firstPublicationYear}` : ""}
          </p>
          <ul className="space-y-1 text-sm">
            {creators.map((c) => (
              <li key={`${c.id}-${c.role}`} className="flex flex-wrap items-center gap-2">
                <Link to={`/creators/${c.id}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{c.name}</Link>
                <Form method="post" className="flex items-center gap-1">
                  <input type="hidden" name="intent" value="set_creator_role" />
                  <input type="hidden" name="creatorId" value={c.id} />
                  <input type="hidden" name="fromRole" value={c.role} />
                  <Select name="role" defaultValue={c.role} aria-label={`Role for ${c.name}`}>
                    {WORK_CREATOR_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </Select>
                  <Button type="submit" variant="secondary" size="sm">Set role</Button>
                </Form>
                <Form method="post">
                  <input type="hidden" name="intent" value="remove_creator" />
                  <input type="hidden" name="creatorId" value={c.id} />
                  <input type="hidden" name="role" value={c.role} />
                  <Button type="submit" variant="secondary" size="sm">Remove</Button>
                </Form>
              </li>
            ))}
            {creators.length === 0 ? (
              <li className="text-xs text-gray-500 dark:text-gray-400">No creators yet.</li>
            ) : null}
          </ul>
          <Form method="post" className="flex flex-wrap items-center gap-2 pt-1">
            <input type="hidden" name="intent" value="add_creator" />
            <Input name="name" placeholder="Creator name" className="min-w-40" list="creator-suggestions" />
            <datalist id="creator-suggestions">
              {addableCreators.rows.map((c) => <option key={c.id} value={c.name} />)}
            </datalist>
            <Select name="role" defaultValue="author" aria-label="Role">
              {WORK_CREATOR_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
            <Button type="submit" variant="secondary" size="sm">Add creator</Button>
          </Form>
          {addableCreators.truncated ? (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Showing the 50 most-credited matches. Type more to narrow the list.
            </p>
          ) : null}
          <Form method="get" className="flex flex-wrap items-center gap-2 pt-1">
            <Input
              name="creatorQ" defaultValue={creatorQ} placeholder="Filter creators by name"
              className="w-52" aria-label="Filter creators by name"
            />
            <Button type="submit" variant="secondary" size="sm">Filter</Button>
          </Form>
          {seriesRows.map((s) => (
            <p key={s.id}>
              <Link to={`/series/${s.id}`} className="hover:text-orange-600 dark:hover:text-orange-400">{s.name}</Link>
              {s.position ? ` #${s.position}` : ""}
            </p>
          ))}
          {entry ? <Badge tone={entry.status}>{entry.status}</Badge> : null}
          {/* Narrower than the series list's unread badge, on purpose: these links help you
              GET a book, so they show only when you do not have it yet. A book you are
              part-way through counts as unfinished there but is already in your hands, and a
              borrow link on it would be noise. */}
          {!entry || entry.status === "want_to_read" ? (
            <span className="inline-flex items-center gap-2 pt-1">
              <a
                href={`https://sjpl.bibliocommons.com/v2/search?query=${encodeURIComponent(borrowQuery)}&searchType=keyword`}
                target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-orange-600 dark:text-gray-400 dark:hover:text-orange-400"
                aria-label={`Find ${w.title} in the San Jose Public Library catalogue`}
              >
                <Library className="h-3.5 w-3.5" aria-hidden="true" /> Borrow
              </a>
              <a
                href={`https://www.google.com/search?tbm=bks&q=${encodeURIComponent(borrowQuery)}`}
                target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-orange-600 dark:text-gray-400 dark:hover:text-orange-400"
                aria-label={`Find ${w.title} on Google Books`}
              >
                <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" /> Buy
              </a>
            </span>
          ) : null}
          <Form method="get" className="flex flex-wrap items-center gap-2 pt-1">
            <Input
              name="seriesQ" defaultValue={seriesQ} placeholder="Filter series by name"
              className="w-52" aria-label="Filter series by name"
            />
            <Button type="submit" variant="secondary" size="sm">Filter</Button>
          </Form>
          {addableSeries.length ? (
            <Form method="post" className="flex flex-wrap items-center gap-2 pt-1">
              <input type="hidden" name="intent" value="add_to_series" />
              <Select name="seriesId" className="min-w-40">
                {addableSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
              <Input name="position" type="number" step="any" placeholder="#" className="w-16" />
              <Button type="submit" variant="secondary" size="sm">Add to series</Button>
            </Form>
          ) : (
            <p className="pt-1 text-xs text-gray-500 dark:text-gray-400">
              {seriesQ ? `No series matching "${seriesQ}".` : "No other series of this type to add this to."}
            </p>
          )}
        </div>
      </div>

      <Card className="mb-6">
        <h2 className="mb-3 text-sm font-semibold text-gray-500 dark:text-gray-400">Edit details</h2>
        <Form method="post" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="intent" value="edit_work" />
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
            Title
            <Input name="title" defaultValue={w.title} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Type
            <Select name="mediaType" defaultValue={w.mediaType}>
              {MEDIA_TYPES.map((t) => <option key={t}>{t}</option>)}
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            First published
            <Input
              name="firstPublicationYear" type="number" defaultValue={w.firstPublicationYear ?? ""}
              placeholder="year" className="w-24"
            />
          </label>
          <Button type="submit">Save</Button>
        </Form>
      </Card>

      <Card className="mb-6">
        <Form method="post" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="intent" value="set_status" />
          <label className="flex flex-col gap-1 text-sm">
            Status
            <Select name="status" defaultValue={entry?.status ?? "read"}>
              {LIBRARY_STATUSES.map((s) => <option key={s}>{s}</option>)}
            </Select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Rating
            <Input name="rating" type="number" min={1} max={5} defaultValue={entry?.rating ?? ""} placeholder="rating" className="w-20" />
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
            Notes
            <Textarea name="notes" defaultValue={entry?.notes ?? ""} placeholder="notes" />
          </label>
          <Button type="submit">Save</Button>
        </Form>
      </Card>

      <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Editions</h2>
      <ul className="mb-6 space-y-1 text-sm">{editions.map((e) => <li key={e.id}>{e.format} {e.isbn13 ?? e.isbn10 ?? ""}</li>)}</ul>
      <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">History</h2>
      <ul className="space-y-1 text-sm">{events.map((e) => <li key={e.id}>{e.source} · {e.occurredAt ?? e.createdAt}</li>)}</ul>
      <LibraryMaintenance snapshot={snapshot} mergeQ={mergeQ} mergeResults={mergeResults} preview={mergePreview} />
    </div>
  );
}
