import { sql } from "drizzle-orm";
import { MEDIA_TYPES, SERIES_TYPES } from "../lib/media";
import { PRIORITIES } from "../lib/priority";
import { SERIES_KINDS } from "../lib/series-kinds";
import { blob, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
};

export const work = sqliteTable("work", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  mediaType: text("media_type", { enum: MEDIA_TYPES }).notNull().default("book"),
  /** The user chose or confirmed the type, so nothing changes it or asks about it. */
  typeOwn: integer("type_own", { mode: "boolean" }).notNull().default(false),
  /** A book source calls it a comic. See graphic-novels.server.ts. */
  comicLabel: integer("comic_label", { mode: "boolean" }).notNull().default(false),
  firstPublicationYear: integer("first_publication_year"),
  /** The plot, as plain text. See book-details.server.ts for how this and the fields below are filled. */
  description: text("description"),
  /** Where the plot came from. A user's own is never overwritten. */
  descriptionSource: text("description_source", { enum: ["user", "hardcover", "openlibrary", "googlebooks"] }),
  /** A JSON array of tags: up to six when found. */
  subjects: text("subjects").notNull().default("[]"),
  headline: text("headline"),
  pageCount: integer("page_count"),
  /** The user's own tags, tagline and page count, which nothing found replaces. */
  subjectsOwn: integer("subjects_own", { mode: "boolean" }).notNull().default(false),
  headlineOwn: integer("headline_own", { mode: "boolean" }).notNull().default(false),
  pageCountOwn: integer("page_count_own", { mode: "boolean" }).notNull().default(false),
  /** Hardcover's average, 0 to 5, and how many ratings it rests on. */
  averageRating: real("average_rating"),
  ratingsCount: integer("ratings_count"),
  /** When the sources last answered for this book; null means it still needs a lookup. */
  detailsCheckedAt: text("details_checked_at"),
  isCollection: integer("is_collection", { mode: "boolean" }),
  /** The user's own cover (upload or link). See app/lib/covers.server.ts. */
  coverUrl: text("cover_url"),
  coverSource: text("cover_source", { enum: ["upload", "link"] }),
  /** Hardcover's cover, kept apart so removing the user's cover can fall back to it. */
  hardcoverCoverUrl: text("hardcover_cover_url"),
  /** Not out yet. Set by the user, or by saving a future year; cleared when it comes out. See unpublished.server.ts. */
  unpublished: integer("unpublished", { mode: "boolean" }).notNull().default(false),
  /** When the app saw an Unpublished book come out; Tidy lists it as newly published until the user marks it seen. */
  publishedNoticeAt: text("published_notice_at"),
  /** The day it comes out or came out (YYYY-MM-DD), from Hardcover or typed. Null when only a year is known. */
  releaseDate: text("release_date"),
  /** When the release-day notification was sent. See notify.server.ts. */
  releaseAlertedAt: text("release_alerted_at"),
  ...timestamps,
});

/** The bytes of an uploaded cover, served at /covers/:workId. */
export const workCoverImage = sqliteTable("work_cover_image", {
  workId: integer("work_id").primaryKey().references(() => work.id),
  mime: text("mime").notNull(),
  bytes: blob("bytes", { mode: "buffer" }).notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const edition = sqliteTable("edition", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workId: integer("work_id").notNull().references(() => work.id),
  isbn13: text("isbn_13"),
  isbn10: text("isbn_10"),
  format: text("format", { enum: ["print", "ebook", "audiobook", "other"] }).notNull().default("print"),
  publisher: text("publisher"),
  publicationDate: text("publication_date"),
  coverUrl: text("cover_url"),
  ...timestamps,
}, (t) => [index("edition_work").on(t.workId), index("edition_isbn13").on(t.isbn13)]);

export const creator = sqliteTable("creator", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  ...timestamps,
}, (t) => [uniqueIndex("creator_name").on(t.name)]);

export const workCreator = sqliteTable("work_creator", {
  workId: integer("work_id").notNull().references(() => work.id),
  creatorId: integer("creator_id").notNull().references(() => creator.id),
  role: text("role").notNull().default("author"),
}, (t) => [primaryKey({ columns: [t.workId, t.creatorId, t.role] })]);

export const series = sqliteTable("series", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  mediaType: text("media_type", { enum: SERIES_TYPES }).notNull().default("book"),
  /** The user set the type. Otherwise it is worked out from the works, and `mediaType` only stands in for an empty series. */
  typeOwn: integer("type_own", { mode: "boolean" }).notNull().default(false),
  hardcoverSeriesId: integer("hardcover_series_id"),
  hardcoverName: text("hardcover_name"),
  hardcoverSlug: text("hardcover_slug"),
  hardcoverStatus: text("hardcover_status", { enum: ["matched", "manual", "unmatched", "unlinked"] }),
  hardcoverCheckedAt: text("hardcover_checked_at"),
  trackMode: text("track_mode", { enum: ["volumes", "issues"] }).notNull().default("volumes"),
  ...timestamps,
}, (t) => [uniqueIndex("series_name_type").on(t.name, t.mediaType)]);

export const seriesWork = sqliteTable("series_work", {
  seriesId: integer("series_id").notNull().references(() => series.id),
  workId: integer("work_id").notNull().references(() => work.id),
  position: real("position"),
  kind: text("kind", { enum: SERIES_KINDS }),
}, (t) => [primaryKey({ columns: [t.seriesId, t.workId] })]);

/** A "these two works are not duplicates" answer. Always stored with work_a < work_b. */
export const duplicateDismissal = sqliteTable("duplicate_dismissal", {
  workA: integer("work_a").notNull(),
  workB: integer("work_b").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [primaryKey({ columns: [t.workA, t.workB] })]);

export const collectionContent = sqliteTable("collection_content", {
  collectionWorkId: integer("collection_work_id").notNull().references(() => work.id, { onDelete: "cascade" }),
  hardcoverBookId: text("hardcover_book_id").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => [primaryKey({ columns: [t.collectionWorkId, t.hardcoverBookId] })]);

export const collectionStory = sqliteTable("collection_story", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  collectionWorkId: integer("collection_work_id").notNull().references(() => work.id, { onDelete: "cascade" }),
  seriesId: integer("series_id").notNull().references(() => series.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  position: real("position"),
  createdAt: text("created_at").notNull(),
});

/** Something in a collection that no series list supplied; workId is the library book it is, if any. */
export const collectionItem = sqliteTable("collection_item", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  collectionWorkId: integer("collection_work_id").notNull().references(() => work.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  position: real("position"),
  workId: integer("work_id").references(() => work.id, { onDelete: "set null" }),
  createdAt: text("created_at").notNull(),
});

export const seriesMemberShown = sqliteTable("series_member_shown", {
  seriesId: integer("series_id").notNull().references(() => series.id, { onDelete: "cascade" }),
  hardcoverBookId: text("hardcover_book_id").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => [primaryKey({ columns: [t.seriesId, t.hardcoverBookId] })]);

/** "This Hardcover book is not this work" (Not this book). */
export const pairingRejection = sqliteTable("pairing_rejection", {
  workId: integer("work_id").notNull().references(() => work.id),
  hardcoverBookId: text("hardcover_book_id").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [primaryKey({ columns: [t.workId, t.hardcoverBookId] })]);

/** "Keep my number": this work's position differs from Hardcover's on purpose. */
export const keptPosition = sqliteTable("kept_position", {
  seriesId: integer("series_id").notNull().references(() => series.id),
  workId: integer("work_id").notNull().references(() => work.id),
  hardcoverBookId: text("hardcover_book_id").notNull(),
  hardcoverPosition: real("hardcover_position").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [primaryKey({ columns: [t.seriesId, t.workId] })]);

/** "It's fine, keep it": this work is in the series though Hardcover does not list it. */
export const unlistedOk = sqliteTable("unlisted_ok", {
  seriesId: integer("series_id").notNull().references(() => series.id),
  workId: integer("work_id").notNull().references(() => work.id),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [primaryKey({ columns: [t.seriesId, t.workId] })]);

export const seriesMergeUndo = sqliteTable("series_merge_undo", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceName: text("source_name").notNull(),
  sourceMediaType: text("source_media_type", { enum: SERIES_TYPES }).notNull(),
  targetSeriesId: integer("target_series_id").notNull().references(() => series.id),
  movedWorkIds: text("moved_work_ids").notNull(),
  repointedFollowId: integer("repointed_follow_id"),
  deletedFollowStatus: text("deleted_follow_status", { enum: ["active", "archived"] }),
  deletedFollowLastCheckedAt: text("deleted_follow_last_checked_at"),
  movedReleaseIds: text("moved_release_ids"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const externalId = sqliteTable("external_id", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  entityType: text("entity_type", { enum: ["work", "edition", "creator", "series"] }).notNull(),
  entityId: integer("entity_id").notNull(),
  provider: text("provider").notNull(),
  value: text("value").notNull(),
}, (t) => [
  uniqueIndex("external_id_unique").on(t.provider, t.value, t.entityType),
  index("external_id_entity").on(t.entityType, t.entityId),
]);

export const libraryEntry = sqliteTable("library_entry", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workId: integer("work_id").notNull().references(() => work.id).unique(),
  status: text("status", { enum: ["want_to_read", "in_progress", "read", "abandoned", "excluded"] }).notNull().default("read"),
  rating: integer("rating"),
  notes: text("notes"),
  statusOverridden: integer("status_overridden", { mode: "boolean" }).notNull().default(false),
  /** Placement on Now's Up next; null is the default. See app/lib/priority.ts. */
  priority: text("priority", { enum: PRIORITIES }),
  /** When the priority was last set (ISO). Orders High books; unlike updated_at, a rating or note edit leaves it alone. */
  prioritySetAt: text("priority_set_at"),
  ...timestamps,
});

export const consumptionEvent = sqliteTable("consumption_event", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workId: integer("work_id").notNull().references(() => work.id),
  editionId: integer("edition_id").references(() => edition.id),
  source: text("source", { enum: ["sjpl", "manual", "barcode", "vision"] }).notNull(),
  occurredAt: text("occurred_at"),
  sourceOrdinal: integer("source_ordinal"),
  rawData: text("raw_data"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [index("event_work").on(t.workId)]);

export const follow = sqliteTable("follow", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  targetType: text("target_type", { enum: ["series", "creator"] }).notNull(),
  targetId: integer("target_id").notNull(),
  status: text("status", { enum: ["active", "archived"] }).notNull().default("active"),
  lastCheckedAt: text("last_checked_at"),
  ...timestamps,
}, (t) => [uniqueIndex("follow_target").on(t.targetType, t.targetId)]);

export const followSuppression = sqliteTable("follow_suppression", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  targetType: text("target_type", { enum: ["series", "creator"] }).notNull(),
  targetId: integer("target_id").notNull(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [uniqueIndex("follow_suppression_target").on(t.targetType, t.targetId)]);

export const release = sqliteTable("release", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  followId: integer("follow_id").notNull().references(() => follow.id),
  title: text("title").notNull(),
  provider: text("provider").notNull(),
  providerRef: text("provider_ref").notNull(),
  matchKey: text("match_key").notNull().default(""),
  origin: text("origin", { enum: ["sweep", "backlist"] }).notNull().default("sweep"),
  publicationDate: text("publication_date"),
  language: text("language"),
  state: text("state", { enum: ["new", "seen", "added", "dismissed"] }).notNull().default("new"),
  rawData: text("raw_data"),
  /** The plot as plain text, where it came from, up to six tags as JSON, and when the sources last answered. See release-plots.server.ts. */
  plot: text("plot"),
  plotSource: text("plot_source", { enum: ["hardcover", "openlibrary", "googlebooks"] }),
  plotTags: text("plot_tags").notNull().default("[]"),
  plotCheckedAt: text("plot_checked_at"),
  ...timestamps,
}, (t) => [uniqueIndex("release_match").on(t.followId, t.matchKey)]);

export const importBatch = sqliteTable("import_batch", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  source: text("source").notNull(),
  status: text("status", { enum: ["created", "processing", "done"] }).notNull().default("created"),
  imagePath: text("image_path"),
  imageWidth: integer("image_width"),
  imageHeight: integer("image_height"),
  ...timestamps,
});

export const importItem = sqliteTable("import_item", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  batchId: integer("batch_id").notNull().references(() => importBatch.id),
  raw: text("raw").notNull(),
  workId: integer("work_id").references(() => work.id),
  status: text("status", {
    enum: ["pending", "auto", "duplicate", "needs_review", "resolved", "skipped", "unresolved"],
  }).notNull().default("pending"),
  method: text("method"),
  candidates: text("candidates"),
  error: text("error"),
  unavailableProviders: text("unavailable_providers"),
  ...timestamps,
}, (t) => [index("item_batch").on(t.batchId), index("item_status").on(t.status)]);

export const providerCache = sqliteTable("provider_cache", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  provider: text("provider").notNull(),
  key: text("key").notNull(),
  payload: text("payload").notNull(),
  expiresAt: text("expires_at").notNull(),
}, (t) => [uniqueIndex("cache_key").on(t.provider, t.key)]);

export const jobRun = sqliteTable("job_run", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  type: text("type").notNull(),
  status: text("status", { enum: ["running", "done", "failed"] }).notNull().default("running"),
  summary: text("summary"),
  startedAt: text("started_at").notNull().default(sql`(datetime('now'))`),
  finishedAt: text("finished_at"),
});

/** A data gap the user chose to leave. series_id is 0 for the work-level kinds, never NULL.
 * For `missing_number`, work_id holds the missing number and series_id the series. */
export const gapIgnore = sqliteTable("gap_ignore", {
  kind: text("kind", { enum: ["series_position", "no_creators", "no_year", "same_number", "missing_number"] }).notNull(),
  workId: integer("work_id").notNull(),
  seriesId: integer("series_id").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
}, (t) => [primaryKey({ columns: [t.kind, t.workId, t.seriesId] })]);

/** What a removal or merge changed, for an hour, so it can be undone. See undo.server.ts. */
export const undoAction = sqliteTable("undo_action", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  label: text("label").notNull(),
  /** The page to open once it is undone. */
  path: text("path").notNull(),
  changes: text("changes").notNull(),
  createdAt: text("created_at").notNull(),
});
