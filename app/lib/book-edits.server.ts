import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.server";
import { creator, follow, series, seriesWork, work, workCreator } from "../db/schema";
import { MEDIA_TYPES, type EditResult, type Fields, type MediaType } from "./book-edits";
import { addCreatorToWork, deleteCreator, removeCreatorFromWork, setWorkCreatorRole } from "./creators.server";
import { calendarDate } from "./read-date";
import { formatReleaseDate, parseReleaseDate } from "./release-date";
import { isWorkCreatorRole } from "./roles";
import { isSeriesKind, type SeriesKind } from "./series-kinds";
import { addWorkToSeries, createSeries, deleteSeries, removeWorkFromSeries, setSeriesKind, setWorkPosition } from "./series.server";
import { unpublishedOnSave } from "./unpublished.server";

type Work = typeof work.$inferSelect;

/** Something the user can put right, shown beside the field. */
class Refused extends Error {}

/** Published as the Edit view shows it, and as `set_published` reads it back. */
export const publishedText = (w: Pick<Work, "releaseDate" | "firstPublicationYear">): string =>
  w.releaseDate ? formatReleaseDate(w.releaseDate) : String(w.firstPublicationYear ?? "");

const PLOT_SOURCES = ["user", "hardcover", "openlibrary", "googlebooks"] as const;

function savePublished(db: Db, w: Work, form: FormData): Fields {
  const typed = form.get("published");
  const box = form.get("unpublished");
  let { firstPublicationYear: year, releaseDate } = w;
  if (typed !== null) {
    const text = String(typed).trim();
    const bad = new Refused("Enter a year or a full date, like 2024 or Mar 12, 2024.");
    if (!text) [year, releaseDate] = [null, null];
    else if (/^-?\d{1,4}$/.test(text)) [year, releaseDate] = [Number(text), null];
    else {
      const d = calendarDate(text);
      if (!d?.month || !d.day) throw bad;
      releaseDate = parseReleaseDate(`${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`);
      if (!releaseDate) throw bad;
      year = d.year;
    }
  }
  const dueLater = releaseDate != null && releaseDate > new Date().toISOString().slice(0, 10);
  const unpublished = unpublishedOnSave(dueLater || (box === null ? w.unpublished : box === "1"), year);
  if (box === "0" && typed === null && unpublished) throw new Refused("That date is still to come. Change Published first.");
  db.update(work).set({
    firstPublicationYear: year, releaseDate, unpublished,
    ...(unpublished ? { publishedNoticeAt: null, releaseAlertedAt: null } : {}),
  }).where(eq(work.id, w.id)).run();
  return { intent: "set_published", published: publishedText(w), unpublished: w.unpublished ? "1" : "0" };
}

/** Only a changed plot becomes the user's. An emptied one goes back to the sources, which are asked again. */
function savePlot(db: Db, w: Work, form: FormData): Fields {
  const plot = String(form.get("plot") ?? "").replace(/\r\n?/g, "\n").trim();
  const source = PLOT_SOURCES.find((s) => s === form.get("source")) ?? "user";
  if (plot !== (w.description ?? "")) {
    db.update(work).set(plot ? { description: plot, descriptionSource: source }
      : { description: null, descriptionSource: null, detailsCheckedAt: null }).where(eq(work.id, w.id)).run();
  }
  return { intent: "set_plot", plot: w.description ?? "", ...(w.descriptionSource ? { source: w.descriptionSource } : {}) };
}

function creditOf(db: Db, w: Work, form: FormData, roleField: string) {
  const creatorId = Number(form.get("creatorId"));
  const role = String(form.get(roleField) ?? "");
  const credits = db.select({ name: creator.name, role: workCreator.role }).from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId))
    .where(and(eq(workCreator.workId, w.id), eq(workCreator.creatorId, creatorId))).all();
  const credit = credits.find((c) => c.role === role);
  if (!credit) throw new Refused("That credit is no longer on this book. Reload the page.");
  return { creatorId, role, name: credit.name, roles: credits.map((c) => c.role as string) };
}

function newRole(form: FormData) {
  const role = String(form.get("role") ?? "");
  if (!isWorkCreatorRole(role)) throw new Refused("That isn't a role.");
  return role;
}

function addCreator(db: Db, w: Work, form: FormData): EditResult {
  const role = newRole(form);
  if (!String(form.get("name") ?? "").trim()) throw new Refused("Enter a name.");
  const known = new Set(db.select({ id: creator.id }).from(creator).all().map((c) => c.id));
  const count = () => db.select().from(workCreator).where(eq(workCreator.workId, w.id)).all().length;
  const before = count();
  const creatorId = addCreatorToWork(db, w.id, String(form.get("name")), role);
  const { name } = db.select().from(creator).where(eq(creator.id, creatorId)).get()!;
  if (count() === before) throw new Refused(`${name} is already listed as ${role}.`);
  const isNew = !known.has(creatorId);
  return {
    ok: true, saved: `${name} added${isNew ? ", new to your library" : ""}`,
    undo: { intent: "remove_creator", creatorId: String(creatorId), role, ...(isNew ? { forget: "1" } : {}) },
  };
}

function removeCreator(db: Db, w: Work, form: FormData): EditResult {
  const { creatorId, role, name } = creditOf(db, w, form, "role");
  removeCreatorFromWork(db, w.id, creatorId, role);
  // Undoing an add takes back the person it created too, unless they have been used since.
  const used = db.select().from(workCreator).where(eq(workCreator.creatorId, creatorId)).get()
    ?? db.select().from(follow).where(and(eq(follow.targetType, "creator"), eq(follow.targetId, creatorId))).get();
  if (form.get("forget") === "1" && !used) deleteCreator(db, creatorId);
  return { ok: true, saved: `${name} removed`, undo: { intent: "add_creator", name, role } };
}

function saveRole(db: Db, w: Work, form: FormData): EditResult {
  const role = newRole(form);
  const { creatorId, role: fromRole, name, roles } = creditOf(db, w, form, "fromRole");
  setWorkCreatorRole(db, w.id, creatorId, fromRole, role);
  return {
    ok: true, saved: `Role of ${name} saved`,
    // Someone who already had the new role now has one credit instead of two.
    undo: role !== fromRole && roles.includes(role) ? { intent: "add_creator", name, role: fromRole }
      : { intent: "set_creator_role", creatorId: String(creatorId), fromRole: role, role: fromRole },
  };
}

function positionFrom(raw: FormDataEntryValue | null): number | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n)) throw new Refused("Enter a number, like 3 or 2.5.");
  return n;
}

function kindFrom(raw: FormDataEntryValue | null): SeriesKind | null {
  const kind = String(raw ?? "");
  if (kind && !isSeriesKind(kind)) throw new Refused("That isn't a kind.");
  return kind ? (kind as SeriesKind) : null;
}

function membershipOf(db: Db, w: Work, form: FormData) {
  const seriesId = Number(form.get("seriesId"));
  const link = db.select({ position: seriesWork.position, kind: seriesWork.kind, name: series.name }).from(seriesWork)
    .innerJoin(series, eq(series.id, seriesWork.seriesId))
    .where(and(eq(seriesWork.seriesId, seriesId), eq(seriesWork.workId, w.id))).get();
  if (!link) throw new Refused("This book is no longer in that series. Reload the page.");
  return { seriesId, ...link };
}

const text = (v: string | number | null) => String(v ?? "");

function addToSeries(db: Db, w: Work, form: FormData): EditResult {
  const position = positionFrom(form.get("position"));
  const kind = kindFrom(form.get("kind"));
  const name = String(form.get("name") ?? "").trim().replace(/\s+/g, " ");
  if (!name && form.get("seriesId") === null) throw new Refused("Enter a series name.");
  const target = name ? createSeries(db, { name, mediaType: w.mediaType }) : { seriesId: Number(form.get("seriesId")), created: false };
  const s = db.select().from(series).where(eq(series.id, target.seriesId)).get();
  if (!s) throw new Refused("That series no longer exists.");
  if (s.mediaType !== w.mediaType) throw new Refused(`${s.name} is a series of a different type.`);
  const there = db.select().from(seriesWork).where(and(eq(seriesWork.seriesId, s.id), eq(seriesWork.workId, w.id))).get();
  if (there) throw new Refused(`This book is already in ${s.name}.`);
  addWorkToSeries(db, s.id, w.id, position);
  if (kind) setSeriesKind(db, s.id, w.id, kind);
  return {
    ok: true, saved: `Added to ${s.name}${target.created ? ", a new series" : ""}`,
    undo: { intent: "remove_from_series", seriesId: String(s.id), ...(target.created ? { forget: "1" } : {}) },
  };
}

function saveMembership(db: Db, w: Work, form: FormData): EditResult {
  const m = membershipOf(db, w, form);
  const [number, kind] = [form.get("position"), form.get("kind")];
  const undo: Fields = { intent: "set_series_membership", seriesId: String(m.seriesId) };
  if (number !== null) {
    setWorkPosition(db, m.seriesId, w.id, positionFrom(number));
    undo.position = text(m.position);
  }
  if (kind !== null) {
    setSeriesKind(db, m.seriesId, w.id, kindFrom(kind));
    undo.kind = text(m.kind);
  }
  return { ok: true, saved: `${number !== null ? "Number" : "Kind"} in ${m.name} saved`, undo };
}

function leaveSeries(db: Db, w: Work, form: FormData): EditResult {
  const m = membershipOf(db, w, form);
  removeWorkFromSeries(db, m.seriesId, w.id);
  // As with a creator: undoing an add takes back the series it made, unless something uses it by now.
  const used = db.select().from(seriesWork).where(eq(seriesWork.seriesId, m.seriesId)).get()
    ?? db.select().from(follow).where(and(eq(follow.targetType, "series"), eq(follow.targetId, m.seriesId))).get();
  if (form.get("forget") === "1" && !used) deleteSeries(db, m.seriesId);
  return {
    ok: true, saved: `Removed from ${m.name}`,
    undo: { intent: "add_to_series", seriesId: String(m.seriesId), position: text(m.position), kind: text(m.kind) },
  };
}

function save(db: Db, w: Work, form: FormData): EditResult {
  const set = (v: Partial<typeof work.$inferInsert>) => db.update(work).set(v).where(eq(work.id, w.id)).run();
  switch (String(form.get("intent"))) {
    case "set_title": {
      const title = String(form.get("title") ?? "").trim().replace(/\s+/g, " ");
      if (!title) throw new Refused("A book needs a title.");
      set({ title });
      return { ok: true, saved: "Title saved", undo: { intent: "set_title", title: w.title } };
    }
    case "set_type": {
      const mediaType = form.get("mediaType") as MediaType;
      if (!MEDIA_TYPES.includes(mediaType)) throw new Refused("That isn't a type.");
      set({ mediaType });
      return { ok: true, saved: "Type saved", undo: { intent: "set_type", mediaType: w.mediaType } };
    }
    case "set_published": return { ok: true, saved: "Published saved", undo: savePublished(db, w, form) };
    case "set_plot": return { ok: true, saved: "Plot saved", undo: savePlot(db, w, form) };
    case "set_collection": {
      const answer = String(form.get("collection") ?? "");
      set({ isCollection: answer === "" ? null : answer === "1" });
      return { ok: true, saved: "Collection saved", undo: { intent: "set_collection", collection: w.isCollection === null ? "" : w.isCollection ? "1" : "0" } };
    }
    case "add_creator": return addCreator(db, w, form);
    case "remove_creator": return removeCreator(db, w, form);
    case "set_creator_role": return saveRole(db, w, form);
    case "add_to_series": return addToSeries(db, w, form);
    case "set_series_membership": return saveMembership(db, w, form);
    case "remove_from_series": return leaveSeries(db, w, form);
    default: throw new Error("not a field save");
  }
}

/** Saves one field of the Edit view (see EDIT_INTENTS). The result names what saved and carries the fields that undo it. */
export function editBook(db: Db, workId: number, form: FormData): EditResult {
  try {
    return db.transaction(() => {
      const w = db.select().from(work).where(eq(work.id, workId)).get();
      if (!w) throw new Refused("This book is no longer in your library.");
      return save(db, w, form);
    });
  } catch (e) {
    if (e instanceof Refused) return { error: e.message };
    throw e;
  }
}
