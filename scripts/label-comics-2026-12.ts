import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../app/db/client.server";
import { edition, externalId, providerCache, work } from "../app/db/schema";
import { hasComicLabel } from "../app/lib/book-text";
import { graphicNovelQuestions } from "../app/lib/graphic-novels.server";

// Once, for the books added before the app kept the label: marks those a source calls a comic, going by the answers
// already saved in provider_cache, expired ones included. No network, and no book changes type: Tidy up asks first.
// `--dry-run` only reports.
const dryRun = process.argv.includes("--dry-run");
const db = getDb();

const labelled = new Set<string>();
const isbnKey = (v: unknown) => `isbn:${String(v).replace(/[^0-9X]/gi, "").toUpperCase()}`;
const lastPart = (v: unknown) => String(v).split("/").pop()!;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const names = (v: unknown) => list(v).map((x) => (typeof x === "string" ? x : (x as { name?: string; tag?: string } | null)?.tag ?? (x as { name?: string } | null)?.name))
  .filter((x): x is string => typeof x === "string");

/** Any object that carries labels, with every id it or the edition around it goes by. */
function walk(value: unknown, parent: Record<string, unknown> | null): void {
  if (Array.isArray(value)) return value.forEach((v) => walk(v, parent));
  if (!value || typeof value !== "object") return;
  const o = value as Record<string, unknown>;
  const keys: string[] = [];
  let labels: string[] = [];
  if (o.cached_tags && typeof o.cached_tags === "object") {
    labels = Object.values(o.cached_tags).flatMap(names);
    keys.push(`hardcover:${o.id}`, ...[parent?.isbn_13, parent?.isbn_10].filter(Boolean).map(isbnKey));
  } else if (o.industryIdentifiers) {
    labels = names(o.categories);
    keys.push(...list(o.industryIdentifiers).map((i) => isbnKey((i as { identifier?: string }).identifier)));
  } else if (o.subjects ?? o.subject) {
    labels = names(o.subjects ?? o.subject);
    if (typeof o.key === "string") keys.push(`openlibrary:${lastPart(o.key)}`);
    for (const w of list(o.works)) keys.push(`openlibrary:${lastPart((w as { key?: string }).key)}`);
    keys.push(...[...list(o.isbn_13), ...list(o.isbn_10), ...list(o.isbn)].map(isbnKey));
  }
  if (hasComicLabel(labels)) keys.forEach((k) => labelled.add(k));
  Object.values(o).forEach((v) => walk(v, o));
}
for (const { payload } of db.select({ payload: providerCache.payload }).from(providerCache).all()) walk(JSON.parse(payload), null);

const ids = new Set<number>();
for (const x of db.select().from(externalId).where(eq(externalId.entityType, "work")).all()) {
  if (labelled.has(`${x.provider}:${lastPart(x.value)}`)) ids.add(x.entityId);
}
for (const e of db.select().from(edition).all()) {
  if ([e.isbn13, e.isbn10].some((i) => i && labelled.has(isbnKey(i)))) ids.add(e.workId);
}
const books = db.select({ id: work.id }).from(work).where(and(inArray(work.id, [...ids]), inArray(work.mediaType, ["book", "graphic_novel"]))).all().map((r) => r.id);

if (dryRun) {
  console.log(`${books.length} books carry a comics label. Dry run: nothing was changed.`);
} else {
  db.update(work).set({ comicLabel: true }).where(inArray(work.id, books)).run();
  const asked = graphicNovelQuestions(db);
  const count = (suggested: boolean) => asked.filter((q) => q.suggested === suggested).reduce((n, q) => n + q.books.length, 0);
  console.log(`${books.length} books carry a comics label. No book changed type.`);
  console.log(`Open Tidy up: ${count(true)} books start ticked as graphic novels, ${count(false)} more to decide.`);
}
