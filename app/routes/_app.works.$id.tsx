import { and, eq } from "drizzle-orm";
import type { ReactNode } from "react";
import { data, Form, Link, redirect, useLoaderData, useSearchParams } from "react-router";
import { LibraryMaintenance } from "../components/LibraryMaintenance";
import type { Route } from "./+types/_app.works.$id";
import { Textarea } from "../components/Textarea";
import { Button } from "../components/Button";
import { seriesNeighbours } from "../lib/series-neighbours.server";
import { isDetailsFillRunning, maybeStartDetailsFill } from "../lib/book-details.server";
import { CollectedInLine } from "../components/CollectedInLine";
import { CollectionBooks } from "../components/CollectionBooks";
import { SeriesNeighbours } from "../components/SeriesNeighbours";
import { BookPlot } from "../components/BookPlot";
import { ChangeCover } from "../components/ChangeCover";
import { CoverThumb } from "../components/CoverThumb";
import { EditSection } from "../components/EditSection";
import { addedFrom } from "../lib/added-from.server";
import { expectsCreators } from "../lib/media";
import { GAP } from "../lib/ui";
import { Input } from "../components/Input";
import { BookFacts, IsbnList, type Fact } from "../components/BookFacts";
import { Credits } from "../components/Credits";
import { RowMenu } from "../components/RowMenu";
import { Select } from "../components/Select";
import { YourCopy } from "../components/YourCopy";
import { getDb } from "../db/client.server";
import { creator, edition, libraryEntry, series, seriesWork, work, workCreator } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { deleteWork, mergeWorks, upsertLibraryEntry } from "../lib/catalog.server";
import type { CollectedIn } from "../lib/collected-in";
import { collectionsHolding } from "../lib/collected-in.server";
import { collectionListing, type CollectionListing } from "../lib/collection-listing.server";
import { hardcoverSaysCollection } from "../lib/collection-answer.server";
import { getProviders, getSeriesSource } from "../providers/index.server";
import { formatReleaseDate, parseReleaseDate } from "../lib/release-date";
import { isUnpublished, unpublishedOnSave } from "../lib/unpublished.server";
import { clearUserCover, CoverError, displayCover, MAX_COVER_BYTES, setLinkCover, setUploadCover } from "../lib/covers.server";
import { addCreatorToWork, creatorsNotOnWork, removeCreatorFromWork, setWorkCreatorRole } from "../lib/creators.server";
import type { MergeCandidate } from "../lib/merge-entries";
import { cn } from "../lib/cn";
import { localDay, parseReadDate } from "../lib/read-date";
import { addReading, changeReading, readingsOf, removeReading, setStatus } from "../lib/read-dates.server";
import { borrowSearchUrl } from "../lib/config.server";
import { isLibraryStatus } from "../lib/library-status";
import { isPriority } from "../lib/priority";
import { isWorkCreatorRole, WORK_CREATOR_ROLES } from "../lib/roles";
import { creditGroups, externalLinks } from "../lib/work-page";
import { searchLibrary } from "../lib/search.server";
import { isSeriesKind, KIND_LABEL, SERIES_KINDS, type SeriesKind } from "../lib/series-kinds";
import { addWorkToSeries, seriesNotContainingWork, setSeriesKind, setWorkPosition } from "../lib/series.server";
import { mergePreview, workSnapshot } from "../lib/work-maintenance.server";

const MEDIA_TYPES = ["book", "movie", "tv", "podcast"] as const;

/** Hardcover averages resting on fewer ratings than this say little. */
const MIN_RATINGS = 10;

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const id = Number(params.id);
  const [w] = db.select().from(work).where(eq(work.id, id)).all();
  if (!w) throw new Response("not found", { status: 404 });
  const creators = db.select({ id: creator.id, name: creator.name, role: workCreator.role })
    .from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, id)).all();
  const seriesRows = db.select({ id: series.id, name: series.name, position: seriesWork.position, kind: seriesWork.kind })
    .from(seriesWork).innerJoin(series, eq(series.id, seriesWork.seriesId))
    .where(eq(seriesWork.workId, id)).all();
  const editions = db.select().from(edition).where(eq(edition.workId, id)).all();
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all();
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
  let hardcoverCollection = false;
  try {
    hardcoverCollection = await hardcoverSaysCollection(db, getSeriesSource(db), id);
  } catch (err) {
    console.error("work page: could not read Hardcover's collection answer", err);
  }
  let contents: CollectionListing[] = [];
  if (w.isCollection ?? hardcoverCollection) {
    try {
      contents = await collectionListing(db, getSeriesSource(db), id, seriesRows);
    } catch (err) {
      console.error("work page: could not list what the collection holds", err);
    }
  }
  let collectedIn: CollectedIn[] = [];
  try {
    collectedIn = await collectionsHolding(db, getSeriesSource(db), id);
  } catch (err) {
    console.error("work page: could not read which collections hold the book", err);
  }
  // Started here too, not only by the layout: loaders run together, and this one has to know it is running.
  maybeStartDetailsFill(db, { providers: getProviders(db), seriesSource: getSeriesSource(db) });
  return {
    tags: JSON.parse(w.subjects) as string[],
    lookingUp: w.mediaType === "book" && w.detailsCheckedAt === null && isDetailsFillRunning(),
    neighbours: seriesNeighbours(db, id),
    contents, collectedIn,
    collectionAnswer: w.isCollection, hardcoverSaysCollection: hardcoverCollection,
    w, unpublished: isUnpublished(w), cover: displayCover(db, id), creators, seriesRows, editions, entry: entry ?? null, readings: readingsOf(db, id), addableSeries, seriesQ,
    added: addedFrom(db, id),
    addableCreators: creatorsNotOnWork(db, id, creatorQ),
    creatorQ,
    snapshot: workSnapshot(db, id)!,
    mergeQ,
    mergeResults,
    mergePreview: preview,
    borrowUrl: borrowSearchUrl(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  // Only a cover upload is ever large; refuse an oversized body before buffering it.
  if (Number(request.headers.get("content-length") ?? 0) > MAX_COVER_BYTES + 64 * 1024) {
    return data({ error: "That image is too large (2 MB at most)." }, { status: 413 });
  }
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
    // Absent leaves the stored date alone; empty clears it. A date decides the year.
    const rawDate = form.get("releaseDate");
    const releaseDate = parseReleaseDate(rawDate === null ? null : String(rawDate));
    if (rawDate && !releaseDate) throw new Response("bad release date", { status: 400 });
    if (releaseDate) firstPublicationYear = Number(releaseDate.slice(0, 4));
    const dueLater = releaseDate != null && releaseDate > new Date().toISOString().slice(0, 10);
    const unpublished = unpublishedOnSave(form.get("unpublished") === "on" || dueLater, firstPublicationYear);
    const id = Number(params.id);
    const db = getDb();
    // Only a changed plot becomes the user's. An emptied one goes back to the sources, which are asked again.
    const rawPlot = form.get("description");
    const plot = rawPlot === null ? null : String(rawPlot).replace(/\r\n?/g, "\n").trim();
    const stored = db.select({ plot: work.description }).from(work).where(eq(work.id, id)).get()?.plot ?? "";
    const plotChange = plot === null || plot === stored ? {}
      : plot ? { description: plot, descriptionSource: "user" as const }
        : { description: null, descriptionSource: null, detailsCheckedAt: null };
    const was = form.get("collectionWas");
    const box = form.get("collection") === "on";
    const collectionChange = was !== null && (was === "1") !== box ? { isCollection: box } : {};
    db.update(work).set({
      title,
      ...plotChange,
      ...collectionChange,
      mediaType: rawMediaType as (typeof MEDIA_TYPES)[number],
      firstPublicationYear,
      unpublished,
      ...(rawDate === null ? {} : { releaseDate }),
      ...(unpublished ? { publishedNoticeAt: null, releaseAlertedAt: null } : {}),
    }).where(eq(work.id, id)).run();
    return null;
  }

  if (intent === "reset_collection") {
    getDb().update(work).set({ isCollection: null }).where(eq(work.id, Number(params.id))).run();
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

  if (intent === "set_series_membership") {
    const seriesId = Number(form.get("seriesId"));
    if (!Number.isInteger(seriesId) || seriesId <= 0) throw new Response("bad series", { status: 400 });
    const rawKind = String(form.get("kind") ?? "");
    if (rawKind !== "" && !isSeriesKind(rawKind)) throw new Response("bad kind", { status: 400 });
    const rawPosition = form.get("position");
    let position: number | null = null;
    if (rawPosition !== null && rawPosition !== "") {
      const n = Number(rawPosition);
      if (!Number.isFinite(n)) throw new Response("bad position", { status: 400 });
      position = n;
    }
    const db = getDb();
    const workId = Number(params.id);
    const [link] = db.select().from(seriesWork)
      .where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, workId))).all();
    if (!link) throw new Response("work is not in this series", { status: 404 });
    db.transaction(() => {
      setWorkPosition(db, seriesId, workId, position);
      setSeriesKind(db, seriesId, workId, rawKind === "" ? null : (rawKind as SeriesKind));
    });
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
    return redirect(`/library?removed=${encodeURIComponent(snap.title)}`);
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
    setStatus(getDb(), id, status);
    return { ok: true as const };
  }

  if (intent === "add_reading" || intent === "set_reading" || intent === "remove_reading") {
    const db = getDb();
    const refuse = (error: string) => data({ error }, { status: 400 });
    const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all();
    if (entry?.status !== "read") return refuse("Mark the book Read first.");
    // No date at all is the "Read today" button.
    const typed = form.get("date");
    const parsed = typed === null ? { date: localDay() } : parseReadDate(String(typed));
    if (intent !== "remove_reading" && "error" in parsed) return refuse(parsed.error);
    const eventId = Number(form.get("eventId"));
    if (intent === "add_reading") addReading(db, id, (parsed as { date: string }).date);
    else if (!(intent === "remove_reading" ? removeReading(db, id, eventId) : changeReading(db, id, eventId, (parsed as { date: string }).date))) {
      return refuse("That reading is no longer here. Reload the page.");
    }
    return { ok: true as const };
  }

  if (intent === "set_priority") {
    const raw = String(form.get("priority") ?? "");
    if (raw !== "" && !isPriority(raw)) return data({ error: "That isn't a priority." }, { status: 400 });
    // Like rating and note: no entry means no status yet, and inserting one would default it to read.
    const [entry] = getDb().select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all();
    if (!entry) return data({ error: "Choose a status first." }, { status: 400 });
    upsertLibraryEntry(getDb(), id, { priority: raw === "" ? null : raw });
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

  if (intent === "set_cover_link" || intent === "set_cover_upload" || intent === "remove_cover") {
    const db = getDb();
    try {
      if (intent === "set_cover_link") setLinkCover(db, id, String(form.get("url") ?? ""));
      else if (intent === "remove_cover") clearUserCover(db, id);
      else {
        const image = form.get("image");
        if (!(image instanceof File)) return data({ error: "Choose an image first." }, { status: 400 });
        setUploadCover(db, id, Buffer.from(await image.arrayBuffer()), image.type);
      }
    } catch (e) {
      if (e instanceof CoverError) return data({ error: e.message }, { status: 400 });
      throw e;
    }
    return { ok: true as const };
  }

  throw new Response("bad intent", { status: 400 });
}

const AUTO_SAVE_INTENTS = new Set(["set_status", "set_rating", "set_notes", "set_cover_link", "set_cover_upload", "remove_cover", "add_reading", "set_reading", "remove_reading"]);

/**
 * The auto-saving fields post through fetchers. A dropped connection or a server error there
 * would otherwise reach the root error boundary, replacing the page and discarding a typed
 * note; return it as the field's error instead, so the note box stays open with its text.
 * Every other intent keeps its existing behaviour.
 */
export async function clientAction({ request, serverAction }: Route.ClientActionArgs) {
  const intent = String((await request.clone().formData()).get("intent"));
  if (!AUTO_SAVE_INTENTS.has(intent)) return serverAction();
  try {
    return await serverAction();
  } catch {
    return { error: "Couldn't save. Check your connection and try again." };
  }
}

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";

const TYPE_LABEL = { book: "Book", movie: "Movie", tv: "TV", podcast: "Podcast" } as const;
const FORMAT_LABEL = { print: "Print", ebook: "Ebook", audiobook: "Audiobook", other: "Other" } as const;

/** The year, "Unpublished" (with its expected date or year, if any), or the No year gap marker. */
function YearLabel({ year, unpublished, releaseDate }: { year: number | null; unpublished: boolean; releaseDate: string | null }) {
  if (unpublished && releaseDate) return <>Unpublished · expected {formatReleaseDate(releaseDate)}</>;
  if (unpublished) return <>{year != null ? `Unpublished · expected ${year}` : "Unpublished"}</>;
  return <>{year ?? <span className={GAP}>No year</span>}</>;
}

export default function WorkPage() {
  const { w, tags, lookingUp, neighbours, contents, collectedIn, collectionAnswer, hardcoverSaysCollection: hcCollection, unpublished, cover, creators, seriesRows, editions, entry, readings, addableSeries, seriesQ, addableCreators, creatorQ, snapshot, mergeQ, mergeResults, mergePreview, borrowUrl, added } = useLoaderData<typeof loader>();
  const collectionIsOn = collectionAnswer ?? hcCollection;
  const [sp] = useSearchParams();
  const merged = sp.get("merged");
  const manage = sp.get("manage");
  const maintenanceOpen = manage === "merge" || manage === "remove" ? manage : null;
  const showMaintenance = maintenanceOpen !== null || mergeQ !== "" || sp.has("mergeWith");
  const rolesByCreator = new Map<number, { name: string; roles: string[] }>();
  for (const c of creators) {
    const r = rolesByCreator.get(c.id) ?? { name: c.name, roles: [] };
    r.roles.push(c.role);
    rolesByCreator.set(c.id, r);
  }
  const positionGap = <span className={GAP}>#? set position</span>;
  const seriesLinks = (gap: ReactNode) => seriesRows.map((s) => (
    <span key={s.id} className="inline-flex items-center gap-1">
      <Link to={`/series/${s.id}`} className={LINK}>{s.name}</Link>
      {s.position !== null ? ` #${s.position}` : (s.kind === null || s.kind === "main") ? gap : null}
      {s.kind !== null && s.kind !== "main" ? ` · ${KIND_LABEL[s.kind as SeriesKind]}` : null}
    </span>
  ));

  const noCreators = expectsCreators(w.mediaType)
    ? <span className={GAP}>No creators</span>
    : <span className="text-gray-500 dark:text-gray-400">No creators</span>;

  const isBook = w.mediaType === "book";
  const isbns = editions.flatMap((e) => e.isbn13 ?? e.isbn10 ?? []);
  const rated = w.averageRating && (w.ratingsCount ?? 0) >= MIN_RATINGS;
  const known: (Fact | false)[] = [
    (unpublished || w.firstPublicationYear != null) && { label: "Published", value: <YearLabel year={w.firstPublicationYear} unpublished={unpublished} releaseDate={w.releaseDate} /> },
    isBook && !!w.pageCount && { label: "Pages", value: w.pageCount },
    { label: "Type", value: `${TYPE_LABEL[w.mediaType]}${collectionIsOn ? " · collection" : ""}` },
    isBook && editions.length > 0 && { label: "Format", value: [...new Set(editions.map((e) => FORMAT_LABEL[e.format]))].join(", ") },
    isBook && isbns.length > 0 && { label: "ISBN", value: <IsbnList isbns={isbns} /> },
    isBook && !!rated && { label: "Hardcover", value: <span title={`${w.ratingsCount} ratings`}>{w.averageRating!.toFixed(1)} of 5</span> },
    !!added.at && { label: "Added", value: <>{formatReleaseDate(added.at!)}{added.from ? <span className="block text-xs text-gray-500 dark:text-gray-400">{added.from}</span> : null}</> },
  ];
  const facts = known.filter((f): f is Fact => !!f);

  return (
    <div>
      {merged ? (
        <p role="status" className="mb-4 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800 dark:bg-green-950 dark:text-green-200">
          Merged "{merged}" into this book.
        </p>
      ) : null}

      <div className="relative mb-8 md:grid md:grid-cols-[184px_minmax(0,1fr)] md:grid-rows-[auto_1fr] md:gap-x-10">
        <ChangeCover workId={w.id} coverSource={w.coverSource}>
          <CoverThumb coverUrl={cover} mediaType={w.mediaType} size="page" />
        </ChangeCover>
        <div className="mt-4 space-y-8 md:col-start-2 md:row-span-2 md:row-start-1 md:mt-0">
          <div className="space-y-4">
            <div className="space-y-1 md:pr-12">
              <h1 className="text-balance font-serif text-2xl font-semibold text-gray-900 md:text-3xl dark:text-gray-50">{w.title}</h1>
              <Credits key={w.id} groups={creditGroups(creators)} />
              {seriesRows.length ? (
                <p className="flex flex-wrap gap-x-1.5 text-sm text-gray-600 dark:text-gray-400">
                  {seriesLinks(null).map((l, i) => <span key={i}>{l}{i < seriesRows.length - 1 ? "," : ""}</span>)}
                </p>
              ) : null}
              <CollectedInLine collections={collectedIn} />
            </div>
            <YourCopy key={w.id} entry={entry} readings={readings} />
          </div>
          {w.mediaType === "book" || w.description ? (
            <BookPlot key={`plot-${w.id}`} headline={w.headline} plot={w.description} tags={tags} looking={lookingUp} />
          ) : null}
          <CollectionBooks workId={w.id} lists={contents} />
          <SeriesNeighbours lists={neighbours} />
        </div>
        <BookFacts
          key={`facts-${w.id}`} facts={facts} links={externalLinks(w.title, creators[0]?.name, borrowUrl)}
          className="mt-8 border-t border-gray-200 pt-5 md:col-start-1 md:row-start-2 md:mt-5 md:border-0 md:pt-0 dark:border-gray-800"
        />
        <div className="absolute right-0 top-0">
          <RowMenu label="Book actions">
            <Link to="?manage=merge#library-maintenance" className="block rounded px-2 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800">Merge into another book…</Link>
            <Link to="?manage=remove#library-maintenance" className="block rounded px-2 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800">Remove from library…</Link>
            <Form method="post">
              <input type="hidden" name="intent" value="set_status" />
              <button type="submit" name="status" value="excluded" className="w-full rounded px-2 py-1.5 text-left hover:bg-gray-100 dark:hover:bg-gray-800">Mark as excluded</button>
            </Form>
          </RowMenu>
        </div>
      </div>

      <EditSection
        key={`creators-`} id="creators" heading="Creators" defaultOpen={creatorQ !== ""}
        summary={creators.length ? (
          <ul className="space-y-0.5">
            {[...rolesByCreator].map(([cid, c]) => (
              <li key={cid}><Link to={`/creators/${cid}`} className={LINK}>{c.name}</Link> <span className="text-gray-500 dark:text-gray-400">— {c.roles.join(", ")}</span></li>
            ))}
          </ul>
        ) : noCreators}
      >
        <ul className="space-y-1">
          {creators.map((c) => (
            <li key={`${c.id}-${c.role}`} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{c.name}</span>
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
        </ul>
        <Form method="post" className="flex flex-wrap items-center gap-2">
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
        <Form method="get" preventScrollReset className="flex flex-wrap items-center gap-2">
          <Input
            name="creatorQ" defaultValue={creatorQ} placeholder="Filter creators by name"
            className="w-52" aria-label="Filter creators by name"
          />
          <Button type="submit" variant="secondary" size="sm">Filter</Button>
        </Form>
      </EditSection>

      <EditSection
        key={`series-`} id="series" heading="Series" defaultOpen={seriesQ !== ""}
        summary={seriesRows.length ? (
          <ul className="space-y-0.5">{seriesLinks(positionGap).map((l, i) => <li key={i}>{l}</li>)}</ul>
        ) : <span className={GAP}>Not in a series</span>}
      >
        {seriesRows.map((s) => (
          <Form key={s.id} method="post" preventScrollReset className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="intent" value="set_series_membership" />
            <input type="hidden" name="seriesId" value={s.id} />
            <span className="min-w-40 text-sm">{s.name}</span>
            <Input
              name="position" type="number" step="any" placeholder="#" defaultValue={s.position ?? ""}
              className="w-16" aria-label={`Position in ${s.name}`}
            />
            <Select name="kind" defaultValue={s.kind ?? ""} aria-label={`Kind in ${s.name}`}>
              <option value="">Not set</option>
              {SERIES_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
            <Button type="submit" variant="secondary" size="sm" aria-label={`Save ${s.name}`}>Save</Button>
          </Form>
        ))}
        <Form method="get" preventScrollReset className="flex flex-wrap items-center gap-2">
          <Input
            name="seriesQ" defaultValue={seriesQ} placeholder="Filter series by name"
            className="w-52" aria-label="Filter series by name"
          />
          <Button type="submit" variant="secondary" size="sm">Filter</Button>
        </Form>
        {addableSeries.length ? (
          <Form method="post" className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="intent" value="add_to_series" />
            <Select name="seriesId" className="min-w-40">
              {addableSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Input name="position" type="number" step="any" placeholder="#" className="w-16" />
            <Button type="submit" variant="secondary" size="sm">Add to series</Button>
          </Form>
        ) : (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {seriesQ ? `No series matching "${seriesQ}".` : "No other series of this type to add this to."}
          </p>
        )}
      </EditSection>

      <EditSection
        key={`details-`} id="details" heading="Details" defaultOpen={false}
        summary={<span>{w.title} · {w.mediaType} · <YearLabel year={w.firstPublicationYear} unpublished={unpublished} releaseDate={w.releaseDate} /></span>}
      >
        <Form method="post" className="group/details flex flex-wrap items-end gap-3">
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
          <label
            className={`${w.releaseDate ? "flex" : "hidden group-has-[input[name=unpublished]:checked]/details:flex"} flex-col gap-1 text-sm`}
          >
            Release date
            <Input name="releaseDate" type="date" defaultValue={w.releaseDate ?? ""} />
          </label>
          <div className="flex w-full flex-col gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="unpublished" defaultChecked={unpublished} className="h-4 w-4 accent-orange-600" />
              Unpublished
            </label>
            <div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="collection" defaultChecked={collectionIsOn} className="h-4 w-4 accent-orange-600" />
                Collection of stories
              </label>
              {collectionAnswer == null && hcCollection ? (
                <p className="mt-0.5 pl-6 text-xs text-gray-500 dark:text-gray-400">Hardcover says so.</p>
              ) : null}
              {collectionAnswer != null && collectionAnswer !== hcCollection ? (
                <p className="mt-0.5 pl-6 text-xs text-gray-500 dark:text-gray-400">
                  You set this. Hardcover says it {hcCollection ? "is" : "isn't"} one
                  {" · "}
                  <button
                    type="submit" form="reset-collection"
                    className="underline hover:text-orange-600 dark:hover:text-orange-400"
                  >
                    Use Hardcover&apos;s answer
                  </button>
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex w-full flex-col gap-1">
            <label className="flex flex-col gap-1 text-sm">
              Plot
              <Textarea
                key={w.description ?? ""} name="description" rows={5} defaultValue={w.description ?? ""}
                aria-describedby={w.descriptionSource ? "plot-source" : undefined}
              />
            </label>
            {w.descriptionSource ? (
              <p id="plot-source" className="text-xs text-gray-500 dark:text-gray-400">
                {w.descriptionSource === "user" ? "Your own text. Empty the box to look the plot up again."
                  : `From ${w.descriptionSource === "hardcover" ? "Hardcover" : "Open Library"}. If you change it, your version stays.`}
              </p>
            ) : null}
          </div>
          <input type="hidden" name="collectionWas" value={collectionIsOn ? "1" : "0"} />
          <Button type="submit">Save</Button>
        </Form>
        {collectionAnswer != null && collectionAnswer !== hcCollection ? (
          <Form id="reset-collection" method="post">
            <input type="hidden" name="intent" value="reset_collection" />
          </Form>
        ) : null}
      </EditSection>

      {showMaintenance ? (
        <LibraryMaintenance snapshot={snapshot} mergeQ={mergeQ} mergeResults={mergeResults} preview={mergePreview} open={maintenanceOpen} />
      ) : null}
    </div>
  );
}
