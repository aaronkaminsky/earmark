import { and, eq, inArray, ne, or } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { consumptionEvent, edition, externalId, work } from "../db/schema";
import { lookupKeys } from "./book-details.server";
import { FORMATS, Refused, type EditResult, type Fields } from "./book-edits";
import { displayCover } from "./covers.server";
import { cleanIsbn, isValidIsbn, otherIsbnForm } from "./normalize";

type Edition = typeof edition.$inferSelect;
type Isbns = Pick<Edition, "isbn13" | "isbn10">;

/** Both lengths of a typed ISBN. Undo posts the two as they were stored, which may be a lone or a bad one. */
function isbnsFrom(form: FormData): Isbns {
  if (form.has("isbn13") || form.has("isbn10")) {
    return { isbn13: String(form.get("isbn13") ?? "") || null, isbn10: String(form.get("isbn10") ?? "") || null };
  }
  const isbn = cleanIsbn(String(form.get("isbn") ?? ""));
  if (!isbn || !isValidIsbn(isbn)) throw new Refused("That isn't a valid ISBN. Check the digits.");
  return isbn.length === 13 ? { isbn13: isbn, isbn10: otherIsbnForm(isbn) } : { isbn13: otherIsbnForm(isbn), isbn10: isbn };
}

/** One ISBN belongs to one edition of one book. */
function refuseTaken(db: Db, workId: number, isbns: Isbns, editionId = 0): void {
  const taken = [isbns.isbn13, isbns.isbn10].filter((i): i is string => !!i);
  if (!taken.length) return;
  const holder = db.select({ id: work.id, title: work.title }).from(edition).innerJoin(work, eq(work.id, edition.workId))
    .where(and(ne(edition.id, editionId), or(inArray(edition.isbn13, taken), inArray(edition.isbn10, taken)))).get();
  if (holder?.id === workId) throw new Refused("This book already has that ISBN.");
  if (holder) throw new Refused(`“${holder.title}” already has that ISBN.`, holder);
}

function formatFrom(raw: FormDataEntryValue | null): Edition["format"] {
  const format = FORMATS.find((f) => f === (raw ?? "print"));
  if (!format) throw new Refused("That isn't a format.");
  return format;
}

const filled = (o: Record<string, string | null>): Fields =>
  Object.fromEntries(Object.entries(o).filter((e): e is [string, string] => e[1] !== null));
/** Both columns always, so the server knows to take them as they are. */
const stored = (e: Isbns): Fields => ({ isbn13: e.isbn13 ?? "", isbn10: e.isbn10 ?? "" });

export const EDITION_INTENTS: ReadonlySet<string> = new Set(["add_edition", "set_isbn", "set_format", "remove_edition"]);

/** Adds, changes or removes an edition: an ISBN and a format. */
export function saveEdition(db: Db, workId: number, form: FormData): EditResult {
  const intent = String(form.get("intent"));
  const lookedUpBy = lookupKeys(db, workId)!;
  const result = intent === "add_edition" ? addEdition(db, workId, form) : changeEdition(db, workId, form, intent);
  // A book with no match is looked up by its first ISBN, so a new one is worth asking about.
  if (!lookedUpBy.hardcoverId && lookupKeys(db, workId)!.isbn !== lookedUpBy.isbn) {
    db.update(work).set({ detailsCheckedAt: null }).where(eq(work.id, workId)).run();
  }
  return result;
}

function addEdition(db: Db, workId: number, form: FormData): EditResult {
  const isbns = isbnsFrom(form);
  const format = formatFrom(form.get("format"));
  refuseTaken(db, workId, isbns);
  const rest = (k: string) => String(form.get(k) ?? "") || null;
  const { id } = db.insert(edition).values({
    workId, ...isbns, format, publisher: rest("publisher"), publicationDate: rest("publicationDate"), coverUrl: rest("coverUrl"),
  }).returning().get();
  return { ok: true, saved: "ISBN added", undo: { intent: "remove_edition", editionId: String(id) } };
}

function changeEdition(db: Db, workId: number, form: FormData, intent: string): EditResult {
  const e = db.select().from(edition).where(and(eq(edition.id, Number(form.get("editionId"))), eq(edition.workId, workId))).get();
  if (!e) throw new Refused("That ISBN is no longer on this book. Reload the page.");
  const fields = { editionId: String(e.id) };
  if (intent === "set_format") {
    db.update(edition).set({ format: formatFrom(form.get("format")) }).where(eq(edition.id, e.id)).run();
    return { ok: true, saved: "Format saved", undo: { intent, ...fields, format: e.format } };
  }
  if (intent === "set_isbn") {
    const isbns = isbnsFrom(form);
    refuseTaken(db, workId, isbns, e.id);
    db.update(edition).set(isbns).where(eq(edition.id, e.id)).run();
    return { ok: true, saved: "ISBN changed", undo: { intent, ...fields, ...stored(e) } };
  }
  const cover = displayCover(db, workId);
  db.update(consumptionEvent).set({ editionId: null }).where(eq(consumptionEvent.editionId, e.id)).run();
  db.delete(externalId).where(and(eq(externalId.entityType, "edition"), eq(externalId.entityId, e.id))).run();
  db.delete(edition).where(eq(edition.id, e.id)).run();
  return {
    ok: true, saved: displayCover(db, workId) === cover ? "ISBN removed" : "ISBN and its cover removed",
    undo: { intent: "add_edition", ...stored(e), ...filled({ format: e.format, publisher: e.publisher, publicationDate: e.publicationDate, coverUrl: e.coverUrl }) },
  };
}
