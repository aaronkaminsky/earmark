// One-off, run once by hand after the covers update (2026-11): books added from Hardcover's series
// lists never got a cover (that list has no ISBN, so the ISBN cover lookups never ran). This gives
// each such book Hardcover's cover. Kept as a record of what was run; not meant to be re-run.
//
//   node --env-file-if-exists=.env --import tsx scripts/backfill-hardcover-covers-2026-11.ts
import { getDb } from "../app/db/client.server";
import { hardcoverApiToken } from "../app/lib/config.server";
import { cachedPostJson } from "../app/providers/http.server";

const ENDPOINT = "https://api.hardcover.app/v1/graphql";
const BATCH = 50;

const token = hardcoverApiToken();
if (!token) throw new Error("HARDCOVER_API_TOKEN is not set");
const authorization = /^bearer /i.test(token) ? token : `Bearer ${token}`;
const db = getDb();

// Linked to Hardcover, no edition cover, and no Hardcover cover yet. A merged work can carry two
// Hardcover links; its second row then logs "no image" (the first already filled it).
const rows = db.$client.prepare(
  `SELECT w.id workId, w.title, x.value bookId
   FROM work w JOIN external_id x ON x.entity_type = 'work' AND x.entity_id = w.id AND x.provider = 'hardcover'
   WHERE w.hardcover_cover_url IS NULL
     AND NOT EXISTS (SELECT 1 FROM edition e WHERE e.work_id = w.id AND e.cover_url IS NOT NULL)
   ORDER BY w.id`,
).all() as { workId: number; title: string; bookId: string }[];

const update = db.$client.prepare(
  `UPDATE work SET hardcover_cover_url = ? WHERE id = ? AND hardcover_cover_url IS NULL`,
);
const QUERY = `query ($ids: [Int!]) { books(where: { id: { _in: $ids } }) { id image { url } } }`;

let filled = 0;
for (let i = 0; i < rows.length; i += BATCH) {
  const batch = rows.slice(i, i + BATCH);
  const ids = batch.map((r) => Number(r.bookId));
  const json = await cachedPostJson(db, "hardcover", ENDPOINT, { query: QUERY, variables: { ids } }, {
    headers: { authorization }, ttlSeconds: 60, minIntervalMs: 2000,
    rejectBody: (j) => ((j as { errors?: unknown[] }).errors?.length ? JSON.stringify((j as { errors: unknown[] }).errors) : null),
  }) as { data: { books: { id: number; image: { url: string | null } | null }[] } };

  const asked = new Set(ids);
  const images = new Map<number, string>();
  for (const b of json.data.books) {
    if (!asked.has(b.id)) throw new Error(`Hardcover returned book ${b.id}, which was not asked for`);
    if (b.image?.url) images.set(b.id, b.image.url);
  }
  for (const r of batch) {
    const url = images.get(Number(r.bookId));
    if (url && update.run(url, r.workId).changes === 1) {
      filled++;
      console.log(`filled   ${r.title} (work ${r.workId})`);
    } else {
      console.log(`no image ${r.title} (work ${r.workId}, Hardcover book ${r.bookId})`);
    }
  }
}
console.log(`filled ${filled} of ${rows.length}`);
