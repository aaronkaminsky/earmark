import { Search } from "lucide-react";
import { data, Form, Link, redirect, useActionData, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.add";
import { Button } from "../components/Button";
import { CoverThumb } from "../components/CoverThumb";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { libraryEntry, series, work } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { addBookByHand, addConsumptionEvent, ingestCandidate, upsertLibraryEntry } from "../lib/catalog.server";
import { isMediaType, isReading, MEDIA_TYPES, mediaTypeLabel } from "../lib/media";
import { seriesFamilies } from "../lib/series-type.server";
import { cleanIsbn, isValidIsbn, matchKey } from "../lib/normalize";
import { getProviders } from "../providers/index.server";
import { UnavailableProviders } from "../providers/http.server";
import { outageNotice, type UnavailableProvider } from "../providers/outage";
import type { WorkCandidate } from "../providers/types";
import { pageTitle } from "../lib/page-title";

const STATUSES = ["want_to_read", "in_progress", "read", "abandoned"] as const;

export const meta = () => pageTitle("Add");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim();
  const db = getDb();
  // For the add-by-hand form: every series you read, by name.
  const bookSeries = seriesFamilies(db).filter((s) => s.family === "reading").map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!q) {
    return { candidates: [] as WorkCandidate[], unavailable: [] as UnavailableProvider[], providerNames: [] as string[], bookSeries };
  }
  const author = url.searchParams.get("author")?.trim() || undefined;
  const lists: WorkCandidate[][] = [];
  const providers = getProviders(db);
  const unavailable = new UnavailableProviders();
  for (const p of providers) {
    try {
      lists.push(await p.searchWorks({ title: q, author }));
    } catch (e) {
      // A provider being down must not read as "nothing found"; report it instead.
      unavailable.record(e);
    }
  }
  return { candidates: distinctCandidates(lists), unavailable: unavailable.list, providerNames: providers.map((p) => p.name), bookSeries };
}

/**
 * One list per provider, in order. A provider's own results are all distinct books, even when they share a title
 * (Open Library files each Baltimore volume as plain "Baltimore"), so only an exact repeat is dropped. A later
 * provider's result is dropped when an earlier provider already offered that title and author.
 */
export function distinctCandidates(lists: WorkCandidate[][]): WorkCandidate[] {
  const out: WorkCandidate[] = [];
  const ids = new Set<string>();
  const earlierKeys = new Set<string>();
  for (const list of lists) {
    const keys = new Set<string>();
    for (const c of list) {
      const key = matchKey(c.title, c.authors[0]);
      const id = `${c.provider}\u0000${c.externalId}`;
      if (ids.has(id) || earlierKeys.has(key)) continue;
      ids.add(id); keys.add(key); out.push(c);
    }
    for (const k of keys) earlierKeys.add(k);
  }
  return out;
}

function isValidCandidate(v: unknown): v is WorkCandidate {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.title === "string" && c.title.length > 0 &&
    typeof c.provider === "string" &&
    typeof c.externalId === "string" &&
    Array.isArray(c.authors) &&
    Array.isArray(c.isbns)
  );
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();

  if (form.get("intent") === "add_by_hand") return addByHand(db, form);

  let parsed: unknown;
  try {
    parsed = JSON.parse(String(form.get("candidate")));
  } catch {
    throw new Response("bad candidate", { status: 400 });
  }
  if (!isValidCandidate(parsed)) {
    throw new Response("bad candidate", { status: 400 });
  }
  const candidate = parsed;

  const rawStatus = String(form.get("status"));
  if (!STATUSES.includes(rawStatus as (typeof STATUSES)[number])) {
    throw new Response("bad status", { status: 400 });
  }
  const status = rawStatus as (typeof STATUSES)[number];

  const { workId } = ingestCandidate(db, candidate);
  // A book already in the library keeps its status and history; the work page is where to change them.
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, workId)).all();
  if (!entry) {
    upsertLibraryEntry(db, workId, { status });
    if (status === "read" || status === "in_progress") {
      addConsumptionEvent(db, workId, { source: "manual" });
    }
  }
  return redirect(`/works/${workId}`);
}

function addByHand(db: ReturnType<typeof getDb>, form: FormData) {
  const text = (k: string) => String(form.get(k) ?? "").trim();
  const fail = (error: string) => data({ error }, { status: 400 });
  const title = text("title");
  if (!title) return fail("Enter a title.");
  const yearText = text("year");
  if (yearText && !/^\d{1,4}$/.test(yearText)) return fail("Enter the year as a number.");
  const year = yearText ? Number(yearText) : null;
  const isbnText = text("isbn");
  const cleanedIsbn = isbnText ? cleanIsbn(isbnText) : null;
  if (isbnText && (!cleanedIsbn || !isValidIsbn(cleanedIsbn))) return fail("That isn't a valid ISBN — check the digits.");
  const isbn = form.get("withoutIsbn") === "1" ? null : cleanedIsbn;
  const positionText = text("position");
  if (positionText && !/^\d+(\.\d+)?$/.test(positionText)) return fail("Enter the series number as a number.");
  const position = positionText ? Number(positionText) : null;
  const seriesText = text("seriesId");
  const seriesId = seriesText ? Number(seriesText) : null;
  if (seriesId !== null && !db.select({ id: series.id }).from(series).where(eq(series.id, seriesId)).get()) {
    return fail("That series doesn't exist.");
  }
  const status = text("status");
  if (!STATUSES.includes(status as (typeof STATUSES)[number])) return fail("Choose a status.");
  // The form starts on "Book"; left there, a graphic novel series may still make it one.
  const type = text("mediaType") || "book";
  if (!isReading(type) || !isMediaType(type)) return fail("Choose a type.");
  const authors = text("authors").split(",").map((a) => a.trim()).filter(Boolean);
  const { workId, created } = addBookByHand(db, { title, authors, year, isbn, status: status as (typeof STATUSES)[number], seriesId, position,
    ...(type === "book" ? {} : { mediaType: type }) });
  if (!created) {
    const existing = db.select({ title: work.title }).from(work).where(eq(work.id, workId)).get();
    return data({ duplicate: { workId, title: existing?.title ?? "another book" } });
  }
  return redirect(`/works/${workId}`);
}

export default function AddPage() {
  const { candidates, unavailable, providerNames, bookSeries } = useLoaderData<typeof loader>();
  const actionData = useActionData<{ error?: string; duplicate?: { workId: number; title: string } }>();
  const [sp] = useSearchParams();
  const notice = unavailable.length ? outageNotice(unavailable, providerNames) : null;
  return (
    <div>
      <PageHeader title="Add" />
      <Form method="get" action="/add" className="mb-6 flex flex-wrap gap-2">
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="title" aria-label="Title" className="min-w-48 flex-1" />
        <Input name="author" defaultValue={sp.get("author") ?? ""} placeholder="author (optional)" aria-label="Author (optional)" className="min-w-48 flex-1" />
        <Button type="submit">Search</Button>
      </Form>
      <p className="mb-6 -mt-4 text-sm text-gray-500 dark:text-gray-400">
        Grouping books you already have into a series?{" "}
        <Link to="/series/new" className="underline hover:text-orange-600 dark:hover:text-orange-400">
          Create a series
        </Link>
        . Adding a whole shelf at once?{" "}
        <Link to="/scan" className="underline hover:text-orange-600 dark:hover:text-orange-400">
          Scan a photo
        </Link>
        .
      </p>
      {notice && candidates.length ? (
        <p className="mb-4 text-sm text-amber-600 dark:text-amber-400">{notice}</p>
      ) : null}
      <ul className="space-y-2">
        {candidates.map((c, i) => (
          <li
            key={i}
            className="flex items-center gap-3 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
          >
            <CoverThumb coverUrl={c.coverUrl} mediaType={c.mediaType ?? "book"} />
            <div className="flex-1 text-sm">
              {c.title} — {c.authors.join(", ")}
              {c.firstPublicationYear ? ` (${c.firstPublicationYear})` : ""}{" "}
              <span className="text-gray-500 dark:text-gray-400">[{c.provider}]</span>
            </div>
            <Form method="post" className="flex items-center gap-2">
              <input type="hidden" name="intent" value="add" />
              <input type="hidden" name="candidate" value={JSON.stringify(c)} />
              <Select name="status" defaultValue="read">
                {["read", "in_progress", "want_to_read", "abandoned"].map((s) => <option key={s}>{s}</option>)}
              </Select>
              <Button type="submit" variant="secondary">Add</Button>
            </Form>
          </li>
        ))}
      </ul>
      {sp.get("q") && candidates.length === 0 ? (
        <EmptyState
          icon={Search}
          message={notice ?? "No results. Try a different search."}
          tone={notice ? "warning" : "muted"}
          className="mt-4"
        />
      ) : null}
      <details className="mt-8" open={!!actionData?.error || !!actionData?.duplicate}>
        <summary className="cursor-pointer text-sm font-medium text-gray-700 hover:text-orange-700 dark:text-gray-300 dark:hover:text-orange-400">
          Can't find it? Add it by hand
        </summary>
        <Form method="post" aria-label="Add a book by hand" className="mt-3 grid max-w-xl gap-3 text-sm sm:grid-cols-2">
          <input type="hidden" name="intent" value="add_by_hand" />
          {actionData?.error ? <p role="alert" className="text-red-700 sm:col-span-2 dark:text-red-400">{actionData.error}</p> : null}
          {actionData?.duplicate ? (
            <div role="status" className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 sm:col-span-2 dark:border-gray-700 dark:bg-gray-800">
              <p>That ISBN is already on {actionData.duplicate.title}.</p>
              <Link to={`/works/${actionData.duplicate.workId}`} className="underline hover:text-orange-600 dark:hover:text-orange-400">Open that book</Link>
            </div>
          ) : null}
          <label className="space-y-1 sm:col-span-2"><span>Title</span><Input name="title" required className="w-full" /></label>
          <label className="space-y-1 sm:col-span-2"><span>Authors (comma-separated)</span><Input name="authors" className="w-full" /></label>
          <label className="space-y-1"><span>Year</span><Input name="year" inputMode="numeric" className="w-full" /></label>
          <label className="space-y-1"><span>ISBN</span><Input name="isbn" className="w-full" /></label>
          <label className="space-y-1">
            <span>Series</span>
            <Select name="seriesId" defaultValue="" className="w-full">
              <option value="">None</option>
              {bookSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </label>
          <label className="space-y-1"><span>Number in series</span><Input name="position" inputMode="decimal" className="w-full" /></label>
          <label className="space-y-1">
            <span>Type</span>
            <Select name="mediaType" defaultValue="book" className="w-full">
              {MEDIA_TYPES.filter(isReading).map((t) => <option key={t} value={t}>{mediaTypeLabel(t)}</option>)}
            </Select>
          </label>
          <label className="space-y-1">
            <span>Status</span>
            <Select name="status" defaultValue="want_to_read" className="w-full">
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
            </Select>
          </label>
          <div className="flex flex-wrap items-end gap-3">
            <Button type="submit">Add book</Button>
            {actionData?.duplicate ? <Button type="submit" variant="secondary" name="withoutIsbn" value="1">Add anyway without the ISBN</Button> : null}
          </div>
        </Form>
      </details>
    </div>
  );
}
