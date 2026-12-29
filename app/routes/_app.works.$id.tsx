import { eq } from "drizzle-orm";
import { useEffect } from "react";
import { data, Form, Link, redirect, useActionData, useLoaderData, useLocation, useNavigate, useSearchParams } from "react-router";
import { LibraryMaintenance } from "../components/LibraryMaintenance";
import type { Route } from "./+types/_app.works.$id";
import { seriesNeighbours } from "../lib/series-neighbours.server";
import { isDetailsFillRunning, maybeStartDetailsFill } from "../lib/book-details.server";
import { CollectedInLine } from "../components/CollectedInLine";
import { CollectionBooks } from "../components/CollectionBooks";
import { SeriesNeighbours } from "../components/SeriesNeighbours";
import { BookPlot } from "../components/BookPlot";
import { ChangeCover } from "../components/ChangeCover";
import { CoverThumb } from "../components/CoverThumb";
import { addedFrom } from "../lib/added-from.server";
import { expectsCreators, isReading, isWatching, MEDIA_TYPES, mediaTypeLabel, nounFor } from "../lib/media";
import { GAP } from "../lib/ui";
import { BookFacts, IsbnList, type Fact } from "../components/BookFacts";
import { EditEpisodes, EditPages, EditPublished, EditType } from "../components/EditFacts";
import { FIELD, FieldError, TextField } from "../components/EditFields";
import { EditEditions, FORMAT_LABEL, MatchOffer } from "../components/EditEditions";
import { EditMatch, HardcoverRating, MatchFinder } from "../components/HardcoverMatch";
import { EditNames } from "../components/EditNames";
import { Credits } from "../components/Credits";
import { RowMenu } from "../components/RowMenu";
import { ScreenMatch } from "../components/ScreenMatch";
import { YourCopy } from "../components/YourCopy";
import { getDb } from "../db/client.server";
import { creator, edition, libraryEntry, series, seriesWork, work, workCreator } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { deleteWork, mergeWorks, upsertLibraryEntry } from "../lib/catalog.server";
import type { CollectedIn } from "../lib/collected-in";
import { collectionsHolding } from "../lib/collected-in.server";
import { collectionListing, type CollectionListing } from "../lib/collection-listing.server";
import { bookLabels, COLLECTION_INTENTS, saveStoryEdit } from "../lib/collection-edit.server";
import { statusSaved } from "../lib/collection-finish.server";
import { hardcoverSaysCollection } from "../lib/collection-answer.server";
import { getProviders, getScreenSource, getSeriesSource } from "../providers/index.server";
import { formatReleaseDate } from "../lib/release-date";
import { mergedBooks, notWatched, recordUndo, removedBook } from "../lib/undo.server";
import { isUnpublished } from "../lib/unpublished.server";
import { clearUserCover, CoverError, displayCover, MAX_COVER_BYTES, setLinkCover, setUploadCover } from "../lib/covers.server";
import { mergeCandidates } from "../lib/merge-search.server";
import { cn } from "../lib/cn";
import { EDIT_INTENTS, type EditResult } from "../lib/book-edits";
import { publishedText } from "../lib/book-edits.server";
import { findMatches, matchState, saveBookEdit } from "../lib/hardcover-match.server";
import { creatorNames } from "../lib/creators.server";
import { editMode } from "../lib/edit-mode.server";
import { isEditShortcut } from "../lib/nav";
import { publishNotice, setEditor } from "../lib/save-notice";
import { localDay, parseReadDate } from "../lib/read-date";
import { lastWatched } from "../lib/history.server";
import { addReading, changeReading, clearStatus, readingsOf, removeReading, setStatus } from "../lib/read-dates.server";
import { borrowSearchUrl } from "../lib/config.server";
import { isLibraryStatus } from "../lib/library-status";
import { isPriority } from "../lib/priority";
import { creditGroups, externalLinks, screenLinks } from "../lib/work-page";
import { KIND_LABEL, type SeriesKind } from "../lib/series-kinds";
import { seriesNotContainingWork } from "../lib/series.server";
import { isScreenRefreshRunning, maybeStartScreenRefresh, setBookmark } from "../lib/screen.server";
import { screenMatch, screenMatchAction } from "../lib/screen-pages.server";
import { mergePreview, workSnapshot } from "../lib/work-maintenance.server";
import { pageTitle } from "../lib/page-title";

/** Hardcover averages resting on fewer ratings than this say little. */
const MIN_RATINGS = 10;

export const meta = ({ loaderData }: Route.MetaArgs) => pageTitle(loaderData?.w.title ?? "Not found");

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
  const mode = await editMode(request);
  if (mode.done) throw redirect(`/works/${id}`, { headers: { "Set-Cookie": mode.setCookie! } });
  const mergeQ = url.searchParams.get("mergeQ")?.trim() ?? "";
  const found = mergeQ.length >= 2 ? mergeCandidates(db, mergeQ, id) : { rows: [], total: 0 };
  const mergeWith = Number(url.searchParams.get("mergeWith"));
  const preview = Number.isInteger(mergeWith) && mergeWith > 0 ? mergePreview(db, id, mergeWith) : null;
  let hardcoverCollection = false;
  try {
    hardcoverCollection = await hardcoverSaysCollection(db, getSeriesSource(db), id);
  } catch (err) {
    console.error("work page: could not read Hardcover's collection answer", err);
  }
  let contents: CollectionListing | null = null;
  if (w.isCollection ?? hardcoverCollection) {
    try {
      contents = await collectionListing(db, getSeriesSource(db), id);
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
  const snapshot = workSnapshot(db, id)!;
  // Finishing a collection records no reading on its stories; any reading of its own says when it was read instead.
  const readWithin = entry?.status === "read" && snapshot.eventCount === 0 ? collectedIn.filter((c) => c.status === "read") : [];
  // Started here too, not only by the layout: loaders run together, and this one has to know it is running.
  maybeStartDetailsFill(db, { providers: getProviders(db), seriesSource: getSeriesSource(db) });
  maybeStartScreenRefresh(db, getScreenSource(db));
  const isBook = isReading(w.mediaType);
  const source = getSeriesSource(db);
  const hcQ = url.searchParams.get("hcQ")?.trim();
  const searching = mode.editing && isBook && hcQ !== undefined && !!source?.findBooks;
  const page = {
    editing: mode.editing,
    match: mode.editing && isBook ? await matchState(db, source, id) : null,
    finder: searching ? { query: hcQ, ...(hcQ ? await findMatches(db, source, hcQ) : { books: [], error: null }) } : null,
    publishedText: publishedText(w),
    creatorNames: mode.editing ? creatorNames(db) : [],
    seriesNames: mode.editing ? seriesNotContainingWork(db, id).map((s) => s.name) : [],
    tags: JSON.parse(w.subjects) as string[],
    lookingUp: w.detailsCheckedAt === null && (isBook ? isDetailsFillRunning() : isScreenRefreshRunning()),
    screen: isWatching(w.mediaType) ? await screenMatch(db, w, url) : null,
    neighbours: seriesNeighbours(db, id),
    contents, collectedIn, readWithin,
    bookNames: mode.editing && contents ? bookLabels(db, id).map((b) => b.label) : [],
    collectionAnswer: w.isCollection, hardcoverSaysCollection: hardcoverCollection,
    w, unpublished: isUnpublished(w), cover: displayCover(db, id), creators, seriesRows, editions, entry: entry ?? null, readings: readingsOf(db, id),
    stoppedOn: entry?.status === "abandoned" ? lastWatched(db, id) : null,
    added: addedFrom(db, id),
    snapshot,
    mergeQ,
    mergeResults: found.rows,
    mergeTotal: found.total,
    mergePreview: preview,
    borrowUrl: borrowSearchUrl(),
  };
  return mode.setCookie ? data(page, { headers: { "Set-Cookie": mode.setCookie } }) : page;
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  // Only a cover upload is ever large; refuse an oversized body before buffering it.
  if (Number(request.headers.get("content-length") ?? 0) > MAX_COVER_BYTES + 64 * 1024) {
    return data({ error: "That image is too large (2 MB at most)." }, { status: 413 });
  }
  const form = await request.formData();
  const intent = String(form.get("intent"));

  if (EDIT_INTENTS.has(intent)) {
    const db = getDb();
    const result = await (COLLECTION_INTENTS.has(intent) ? saveStoryEdit : saveBookEdit)(db, getSeriesSource(db), Number(params.id), form);
    return "error" in result ? data(result, { status: 400 }) : result;
  }

  if (intent === "remove_work") {
    const db = getDb();
    const id = Number(params.id);
    const snap = workSnapshot(db, id);
    if (!snap) throw new Response("work not found", { status: 404 });
    if (snap.eventCount > 0 && form.get("confirmHistory") !== "1") {
      throw new Response("Tick the confirmation to delete read history", { status: 400 });
    }
    recordUndo(db, removedBook(snap), () => deleteWork(db, id));
    return redirect("/library");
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
    recordUndo(db, mergedBooks([other], kept), () => mergeWorks(db, keepId, otherId));
    return redirect(`/works/${keepId}`);
  }

  // Single-field saves from the book page. Each writes only its own field, and a bad input is
  // returned rather than thrown so a fetcher shows it instead of hitting the error boundary.
  const id = Number(params.id);
  if (intent === "set_status") {
    const status = String(form.get("status"));
    if (!isLibraryStatus(status)) return data({ error: "That isn't a status." }, { status: 400 });
    return statusSaved(setStatus(getDb(), id, status));
  }

  if (intent === "clear_status") {
    const db = getDb();
    const w = db.select().from(work).where(eq(work.id, id)).get();
    const inShow = !!db.select().from(seriesWork).where(eq(seriesWork.workId, id)).get();
    if (w?.mediaType !== "tv" || !inShow) return data({ error: "Only a season of a show can go back to not watched." }, { status: 400 });
    if (db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).get()) recordUndo(db, notWatched(w), () => clearStatus(db, id));
    return { ok: true as const };
  }

  if (intent === "set_episode") {
    const result = setBookmark(getDb(), id, String(form.get("episode") ?? ""));
    return "error" in result ? data(result, { status: 400 }) : result;
  }

  if (intent === "match_movie" || intent === "match_season") return screenMatchAction(getDb(), id, form);

  if (intent === "add_reading" || intent === "set_reading" || intent === "remove_reading") {
    const db = getDb();
    const refuse = (error: string) => data({ error }, { status: 400 });
    const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all();
    if (entry?.status !== "read") return refuse(isWatching(db.select({ t: work.mediaType }).from(work).where(eq(work.id, id)).get()?.t ?? "book") ? "Mark it Watched first." : "Mark the book Read first.");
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

const AUTO_SAVE_INTENTS = new Set([...EDIT_INTENTS, "set_status", "clear_status", "set_rating", "set_notes", "set_episode", "set_cover_link", "set_cover_upload", "remove_cover", "add_reading", "set_reading", "remove_reading"]);

/**
 * The auto-saving fields post through fetchers. A dropped connection or a server error there
 * would otherwise reach the root error boundary, replacing the page and discarding a typed
 * note; return it as the field's error instead, so the note box stays open with its text.
 * Every other intent keeps its existing behaviour. A field of the Edit view, or a status that changed more than the
 * book itself (a finished collection), also announces its result here, not in its
 * component, which may be gone: following a link out of a field saves it on the way.
 */
export async function clientAction({ request, params, serverAction }: Route.ClientActionArgs) {
  const form = await request.clone().formData();
  const intent = String(form.get("intent"));
  if (!AUTO_SAVE_INTENTS.has(intent)) return serverAction();
  let result: unknown;
  try {
    result = await serverAction();
  } catch {
    result = { error: "Couldn't save. Check your connection and try again." };
  }
  if (EDIT_INTENTS.has(intent) || "saved" in (result as object)) {
    const saved = result as EditResult;
    const posted = Object.fromEntries([...form].map(([k, v]) => [k, String(v)]));
    const undoing = posted.undoing === "1";
    publishNotice("error" in saved ? { workId: params.id, text: saved.error, failed: posted }
      : { workId: params.id, text: undoing ? "Undone" : saved.saved, undo: undoing ? undefined : saved.undo });
  }
  return result as Awaited<ReturnType<typeof serverAction>>;
}

/** What to search TMDB for: a season's title may name its season, which no show is called. */
const searchTitle = (w: { title: string; mediaType: string }) => (w.mediaType === "tv" ? w.title.replace(/[\s:,(-]*\bseason\s+\d+\)?\s*$/i, "") || w.title : w.title);
const LINKED = "underline underline-offset-2 hover:text-orange-700 dark:hover:text-orange-400";
const LINK = "hover:text-orange-700 dark:hover:text-orange-400";


/** The year, or "Unpublished" with its expected date or year, if any. */
function YearLabel({ year, unpublished, releaseDate, watched }: { year: number | null; unpublished: boolean; releaseDate: string | null; watched: boolean }) {
  const word = watched ? "Not out yet" : "Unpublished";
  if (unpublished && releaseDate) return <>{word} · expected {formatReleaseDate(releaseDate)}</>;
  if (unpublished) return <>{year != null ? `${word} · expected ${year}` : word}</>;
  return <>{year}</>;
}

/** E does what the Edit link does. */
function useEditShortcut(editing: boolean) {
  const navigate = useNavigate();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isEditShortcut(e)) return;
      e.preventDefault();
      navigate(editing ? "?edit=0" : "?edit=1", { replace: true, preventScrollReset: true });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navigate, editing]);
}

export default function WorkPage() {
  const { w, screen, tags, lookingUp, neighbours, contents, collectedIn, readWithin, bookNames, collectionAnswer, hardcoverSaysCollection: hcCollection, unpublished, cover, creators, seriesRows, editions, entry, readings, stoppedOn, editing, match, finder, publishedText: published, creatorNames, seriesNames, snapshot, mergeQ, mergeResults, mergeTotal, mergePreview, borrowUrl, added } = useLoaderData<typeof loader>();
  const collectionIsOn = collectionAnswer ?? hcCollection;
  const [sp] = useSearchParams();
  const manage = sp.get("manage");
  const maintenanceOpen = manage === "merge" || manage === "remove" ? manage : null;
  const showMaintenance = maintenanceOpen !== null || mergeQ !== "" || sp.has("mergeWith");
  const failed = useActionData<typeof action>();
  useEditShortcut(editing);
  useEffect(() => {
    if (!editing) return;
    setEditor(String(w.id));
    return () => setEditor(null);
  }, [editing, w.id]);
  // A link from Tidy up names the field to fix.
  const { hash } = useLocation();
  useEffect(() => {
    if (!editing || !hash.startsWith("#field-")) return;
    const field = document.getElementById(hash.slice(1));
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "center" });
  }, [editing, hash, w.id]);

  const isBook = isReading(w.mediaType);
  const watched = isWatching(w.mediaType);
  const noun = nounFor(w.mediaType);
  const isbns = editions.flatMap((e) => e.isbn13 ?? e.isbn10 ?? []);
  const rated = w.averageRating && (w.ratingsCount ?? 0) >= MIN_RATINGS;
  const known: (Fact | false)[] = [
    editing ? { label: watched ? "Released" : "Published", value: <EditPublished text={published} unpublished={unpublished} /> }
      : (unpublished || w.firstPublicationYear != null) && { label: watched ? "Released" : "Published", value: <YearLabel year={w.firstPublicationYear} unpublished={unpublished} releaseDate={w.releaseDate} watched={watched} /> },
    isBook && (editing ? { label: "Pages", value: <EditPages pages={w.pageCount} /> } : !!w.pageCount && { label: "Pages", value: w.pageCount }),
    w.mediaType === "tv" && (editing ? { label: "Episodes", value: <EditEpisodes episodes={w.episodeCount} /> } : !!w.episodeCount && { label: "Episodes", value: w.episodeCount }),
    editing ? { label: "Type", value: <EditType mediaType={w.mediaType} types={MEDIA_TYPES.map((t) => [t, mediaTypeLabel(t)] as const)} answer={collectionAnswer} hardcoverSays={hcCollection} stories={!watched} /> }
      : { label: "Type", value: `${mediaTypeLabel(w.mediaType)}${collectionIsOn ? " · collection" : ""}` },
    isBook && !editing && editions.length > 0 && { label: "Format", value: [...new Set(editions.map((e) => FORMAT_LABEL[e.format]))].join(", ") },
    isBook && editing && { label: "ISBN and format", value: <EditEditions editions={editions} matchId={match?.bookId ?? null} /> },
    isBook && !editing && isbns.length > 0 && { label: "ISBN", value: <IsbnList isbns={isbns} /> },
    isBook && (!!rated || editing) && {
      label: "Hardcover",
      value: (
        <>
          {rated ? <HardcoverRating workId={w.id} rating={w.averageRating!} count={w.ratingsCount!} /> : null}
          {match ? <EditMatch key={match.bookId} workId={w.id} match={match} query={[w.title, creators.find((c) => c.role === "author")?.name].filter(Boolean).join(" ")} /> : null}
        </>
      ),
    },
    !!screen?.canSearch && (editing || !screen.href) && {
      label: "TMDB",
      value: <Link to={`?tmdbQ=${encodeURIComponent(searchTitle(w))}`} preventScrollReset className={LINKED}>{screen.href ? "Change match…" : "Find a match…"}</Link>,
    },
    !!added.at && { label: "Added", value: <>{formatReleaseDate(added.at!)}{added.from ? <span className="block text-xs text-gray-500 dark:text-gray-400">{added.from}</span> : null}</> },
  ];
  const facts = known.filter((f): f is Fact => !!f);

  return (
    <div>
      {/* Without JavaScript a refused save comes back as the page's own answer. */}
      {failed && "error" in failed ? <div className="mb-4 [&_span]:text-sm"><FieldError result={failed as EditResult} /></div> : null}
      {failed && "saved" in failed ? <MatchOffer result={failed as EditResult} matchId={match?.bookId ?? null} /> : null}

      <div className="relative mb-8 md:grid md:grid-cols-[184px_minmax(0,1fr)] md:grid-rows-[auto_1fr] md:gap-x-10">
        <ChangeCover workId={w.id} coverSource={w.coverSource}>
          <CoverThumb coverUrl={cover} mediaType={w.mediaType} size="page" />
          {editing && !cover ? <span className={cn(GAP, "absolute left-2 top-2")}>No cover</span> : null}
        </ChangeCover>
        <div className="mt-4 space-y-8 md:col-start-2 md:row-span-2 md:row-start-1 md:mt-0">
          <div className="space-y-4">
            <div className="space-y-1">
              <h1 className="text-balance font-serif text-2xl font-semibold text-gray-900 md:pr-32 md:text-3xl dark:text-gray-50">
                {editing ? (
                  <TextField
                    key={w.id} id="field-title" name="title" label="Title" value={w.title} fields={{ intent: "set_title" }} wrap
                    className={cn(FIELD, "block w-[calc(100%+1rem)] resize-none text-balance")}
                  />
                ) : w.title}
              </h1>
              {editing ? (
                <div className="pt-3">
                  <EditNames
                    key={w.id} credits={creators} memberships={seriesRows} creatorNames={creatorNames} seriesNames={seriesNames}
                    creatorGap={expectsCreators(w.mediaType)}
                  />
                </div>
              ) : (
                <>
                  <Credits key={w.id} groups={creditGroups(creators)} />
                  {seriesRows.length ? (
                    <p className="flex flex-wrap gap-x-1.5 text-sm text-gray-600 dark:text-gray-400">
                      {seriesRows.map((s, i) => (
                        <span key={s.id}>
                          <Link to={`/series/${s.id}`} className={LINK}>{s.name}</Link>
                          {s.position !== null ? ` #${s.position}` : null}
                          {s.kind !== null && s.kind !== "main" ? ` · ${KIND_LABEL[s.kind as SeriesKind]}` : null}
                          {i < seriesRows.length - 1 ? "," : ""}
                        </span>
                      ))}
                    </p>
                  ) : null}
                </>
              )}
              <CollectedInLine collections={collectedIn} />
            </div>
            {screen?.finder ? <ScreenMatch workId={w.id} finder={screen.finder} /> : null}
            {finder ? <MatchFinder key={`match-${w.id}`} workId={w.id} {...finder} /> : null}
            <YourCopy key={w.id} entry={entry} readings={readings} readWithin={readWithin} mediaType={w.mediaType} episodeCount={w.episodeCount} stoppedOn={stoppedOn} clearable={w.mediaType === "tv" && seriesRows.length > 0} />
          </div>
          {isBook || w.description || lookingUp || editing ? (
            <BookPlot key={`plot-${w.id}`} headline={w.headline} plot={w.description} tags={tags} looking={lookingUp} edit={editing ? { source: w.descriptionSource, wanted: isBook, own: isBook && (w.headlineOwn || w.subjectsOwn || w.pageCountOwn) } : undefined} />
          ) : null}
          {contents ? <CollectionBooks key={`contents-${w.id}`} workId={w.id} listing={contents} editing={editing} bookNames={bookNames} /> : null}
          <SeriesNeighbours lists={neighbours} />
        </div>
        <BookFacts
          key={`facts-${w.id}`} facts={facts} noun={noun}
          links={watched ? screenLinks(w.title, screen?.href ?? null) : externalLinks(w.title, creators[0]?.name, borrowUrl)}
          className="mt-8 border-t border-gray-200 pt-5 md:col-start-1 md:row-start-2 md:mt-5 md:border-0 md:pt-0 dark:border-gray-800"
        />
        <div className="absolute right-0 top-0 flex items-center gap-1">
          <Link
            to={editing ? "?edit=0" : "?edit=1"} replace preventScrollReset title={editing ? undefined : `Edit this ${noun} (E)`}
            className={cn("rounded-lg border px-3 py-1 text-sm font-medium", editing ? "border-orange-600 bg-orange-600 text-white hover:bg-orange-700"
              : "border-gray-200 bg-white text-gray-800 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800")}
          >
            {editing ? "Done" : "Edit"}
          </Link>
          <RowMenu label={`${noun[0].toUpperCase()}${noun.slice(1)} actions`}>
            <Link to="?manage=merge#library-maintenance" className="block rounded px-2 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800">Merge into another {noun}…</Link>
            <Link to="?manage=remove#library-maintenance" className="block rounded px-2 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800">Remove from library…</Link>
            <Form method="post">
              <input type="hidden" name="intent" value="set_status" />
              <button type="submit" name="status" value="excluded" className="w-full rounded px-2 py-1.5 text-left hover:bg-gray-100 dark:hover:bg-gray-800">Mark as excluded</button>
            </Form>
          </RowMenu>
        </div>
      </div>

      {showMaintenance ? (
        <LibraryMaintenance snapshot={snapshot} mergeQ={mergeQ} mergeResults={mergeResults} mergeTotal={mergeTotal} preview={mergePreview} open={maintenanceOpen} />
      ) : null}
    </div>
  );
}
