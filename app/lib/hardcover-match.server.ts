import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { externalId, pairingRejection, work } from "../db/schema";
import type { BookHit, CacheOpts, SeriesSource } from "../providers/types";
import { isRefused, lookupKeys, writeDetails } from "./book-details.server";
import { Refused, type EditResult } from "./book-edits";
import { editBook } from "./book-edits.server";
import { hardcoverErrorMessage } from "./hardcover-link.server";
import { cleanIsbn } from "./normalize";
import { parseHardcoverBookRef } from "./series-match";

const PROVIDER = "hardcover";
type Work = typeof work.$inferSelect;

/** Hardcover answered for this book, whether or not a link to it was saved. */
const hasFindings = (w: Work) => w.averageRating !== null || w.descriptionSource === "hardcover" || (w.headline !== null && !w.headlineOwn);

/** The Hardcover book the page's details come from: the first link, else the one its ISBN belongs to. */
async function matchedId(db: Db, source: SeriesSource | null, workId: number, opts: CacheOpts = {}): Promise<string | null> {
  const keys = lookupKeys(db, workId);
  if (keys?.hardcoverId) return keys.hardcoverId;
  if (!keys?.isbn || !source) return null;
  const id = (await source.booksByIsbn([keys.isbn], opts)).get(keys.isbn)?.bookId;
  return id && !isRefused(db, workId, id) ? id : null;
}

export async function resolveMatch(db: Db, source: SeriesSource, workId: number, opts: CacheOpts = {}): Promise<BookHit | null> {
  const id = await matchedId(db, source, workId, opts);
  return id && source.bookByRef ? source.bookByRef({ id }, opts) : null;
}

export type MatchState = { available: boolean; by: "link" | "isbn" | null; bookId: string | null; title: string | null };

/** What the page can say without asking Hardcover. `title` is null until the match has been looked up once. */
export async function matchState(db: Db, source: SeriesSource | null, workId: number): Promise<MatchState> {
  const w = db.select().from(work).where(eq(work.id, workId)).get()!;
  const keys = lookupKeys(db, workId)!;
  const by = keys.hardcoverId ? "link" : keys.isbn && hasFindings(w) ? "isbn" : null;
  const available = !!source?.findBooks;
  const state: MatchState = { available, by, bookId: keys.hardcoverId, title: null };
  if (!by || !available) return state;
  try {
    return { ...state, title: (await resolveMatch(db, source, workId, { cacheOnly: true }))?.title ?? null };
  } catch (e) {
    console.error("reading the cached Hardcover match failed:", e);
    return state;
  }
}

export type FoundBook = BookHit & { here: { id: number; title: string } | null };

/** Books to match to, by words or by a pasted link. */
export async function findMatches(db: Db, source: SeriesSource, input: string): Promise<{ books: FoundBook[]; error: string | null }> {
  const link = /^https?:|hardcover\.app/i.test(input.trim());
  const ref = link ? parseHardcoverBookRef(input) : null;
  if (link && !ref) return { books: [], error: "Paste a hardcover.app book link, or search by title and author." };
  try {
    const hits = ref ? [await source.bookByRef!(ref)].filter((b) => b !== null) : await source.findBooks!(input.trim());
    if (!hits.length) return { books: [], error: ref ? "No Hardcover book found for that link." : "Hardcover has nothing for that." };
    return { books: hits.map((b) => ({ ...b, here: holderOf(db, b.bookId) })), error: null };
  } catch (e) {
    console.error("searching Hardcover failed:", e);
    return { books: [], error: hardcoverErrorMessage(e) };
  }
}

const isLink = (workId: number) => and(eq(externalId.entityType, "work"), eq(externalId.provider, PROVIDER), eq(externalId.entityId, workId));
const linksOf = (db: Db, workId: number) => db.select().from(externalId).where(isLink(workId)).orderBy(externalId.id).all();
const refusalsOf = (db: Db, workId: number) => db.select().from(pairingRejection).where(eq(pairingRejection.workId, workId)).all().map((r) => r.hardcoverBookId);

/** The library book already matched to this Hardcover book. */
const holderOf = (db: Db, bookId: string) => db.select({ id: work.id, title: work.title }).from(externalId).innerJoin(work, eq(work.id, externalId.entityId))
  .where(and(eq(externalId.entityType, "work"), eq(externalId.provider, PROVIDER), eq(externalId.value, bookId))).get() ?? null;

function refuseHeld(db: Db, workId: number, bookId: string): void {
  const holder = holderOf(db, bookId);
  if (holder && holder.id !== workId) throw new Refused(`“${holder.title}” is already matched to that book.`, holder);
}

/** Everything a match change touches, for Undo: a lookup might not bring it all back, or might not be possible. */
function snapshot(db: Db, w: Work) {
  const { description, descriptionSource, headline, pageCount, subjects, averageRating, ratingsCount, hardcoverCoverUrl, detailsCheckedAt } = w;
  return {
    links: linksOf(db, w.id).map((l) => l.value), refused: refusalsOf(db, w.id),
    found: { description, descriptionSource, headline, pageCount, subjects, averageRating, ratingsCount, hardcoverCoverUrl, detailsCheckedAt },
  };
}
const undoTo = (was: ReturnType<typeof snapshot>) => ({ intent: "restore_match", was: JSON.stringify(was) });

/** Takes away what the old match supplied, and has the book looked up again. */
function dropFindings(db: Db, w: Work): void {
  writeDetails(db, w.id, {
    ...(w.descriptionSource === PROVIDER ? { description: null, descriptionSource: null } : {}),
    headline: null, pageCount: null, subjects: "[]", averageRating: null, ratingsCount: null, hardcoverCoverUrl: null, detailsCheckedAt: null,
  });
}

const refuse = (db: Db, workId: number, bookId: string) =>
  db.insert(pairingRejection).values({ workId, hardcoverBookId: bookId }).onConflictDoNothing().run();

function setMatch(db: Db, w: Work, form: FormData): EditResult {
  const bookId = String(form.get("bookId") ?? "");
  if (!/^[\w-]+$/.test(bookId)) throw new Refused("That isn't a Hardcover book.");
  refuseHeld(db, w.id, bookId);
  const undo = undoTo(snapshot(db, w));
  const [shown, ...others] = linksOf(db, w.id);
  if (shown?.value === bookId) throw new Refused("This book is already matched to that one.");
  for (const l of others) if (l.value === bookId) db.delete(externalId).where(eq(externalId.id, l.id)).run();
  // Changed in place, so it stays the first link: the one the page shows and lookups use.
  if (shown) db.update(externalId).set({ value: bookId }).where(eq(externalId.id, shown.id)).run();
  else db.insert(externalId).values({ entityType: "work", entityId: w.id, provider: PROVIDER, value: bookId }).run();
  const old = shown?.value ?? form.get("isbnBookId");
  if (old && old !== bookId) refuse(db, w.id, String(old));
  db.delete(pairingRejection).where(and(eq(pairingRejection.workId, w.id), eq(pairingRejection.hardcoverBookId, bookId))).run();
  dropFindings(db, w);
  return { ok: true, saved: "Hardcover match saved", undo };
}

function unlinkMatch(db: Db, w: Work, form: FormData): EditResult {
  const undo = undoTo(snapshot(db, w));
  const [shown] = linksOf(db, w.id);
  const bookId = shown?.value ?? form.get("isbnBookId");
  if (!bookId) throw new Refused("This book has no Hardcover match.");
  if (shown) db.delete(externalId).where(eq(externalId.id, shown.id)).run();
  refuse(db, w.id, String(bookId));
  dropFindings(db, w);
  return { ok: true, saved: "Hardcover match removed", undo };
}

function restoreMatch(db: Db, w: Work, form: FormData): EditResult {
  const was = JSON.parse(String(form.get("was"))) as ReturnType<typeof snapshot>;
  for (const bookId of was.links) refuseHeld(db, w.id, bookId);
  const undo = undoTo(snapshot(db, w));
  db.delete(externalId).where(isLink(w.id)).run();
  for (const value of was.links) db.insert(externalId).values({ entityType: "work", entityId: w.id, provider: PROVIDER, value }).run();
  db.delete(pairingRejection).where(eq(pairingRejection.workId, w.id)).run();
  for (const bookId of was.refused) refuse(db, w.id, bookId);
  writeDetails(db, w.id, was.found);
  return { ok: true, saved: "Hardcover match saved", undo };
}

export const MATCH_INTENTS: ReadonlySet<string> = new Set(["set_match", "unlink_match", "restore_match"]);

export const saveMatch = (db: Db, w: Work, form: FormData): EditResult =>
  form.get("intent") === "set_match" ? setMatch(db, w, form) : form.get("intent") === "unlink_match" ? unlinkMatch(db, w, form) : restoreMatch(db, w, form);

/** The Hardcover book a newly typed ISBN belongs to, when that isn't the one this book is matched to. Failing to ask is no error. */
async function isbnOffer(db: Db, source: SeriesSource, workId: number, isbn: string) {
  try {
    const links = linksOf(db, workId).map((l) => l.value);
    if (!links.length || !source.bookByRef) return undefined;
    const bookId = (await source.booksByIsbn([isbn])).get(isbn)?.bookId;
    if (!bookId || links.includes(bookId) || isRefused(db, workId, bookId)) return undefined;
    const book = await source.bookByRef({ id: bookId });
    return book ? { bookId, title: book.title } : undefined;
  } catch (e) {
    console.error("checking a new ISBN on Hardcover failed:", e);
    return undefined;
  }
}

/** `editBook`, with the parts that have to ask Hardcover: which book an ISBN stands for, before and after the save. */
export async function saveBookEdit(db: Db, source: SeriesSource | null, workId: number, form: FormData): Promise<EditResult> {
  const intent = String(form.get("intent"));
  // The book behind an ISBN has to be known to be refused. Only Unlink can't do without it.
  form.delete("isbnBookId");
  if ((intent === "unlink_match" || intent === "set_match") && !linksOf(db, workId).length) {
    try {
      const id = await matchedId(db, source, workId, { cacheOnly: intent === "set_match" });
      if (id) form.set("isbnBookId", id);
    } catch (e) {
      if (intent === "unlink_match") return { error: hardcoverErrorMessage(e) };
      console.error("reading the cached Hardcover match failed:", e);
    }
  }
  const result = editBook(db, workId, form);
  if ("error" in result || !source || !form.has("isbn") || (intent !== "add_edition" && intent !== "set_isbn")) return result;
  const offer = await isbnOffer(db, source, workId, cleanIsbn(String(form.get("isbn")))!);
  return offer ? { ...result, offer } : result;
}
