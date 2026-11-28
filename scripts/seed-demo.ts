// Builds a demo library of books that were never written, by long-dead authors, for screenshots
// and for trying the app without importing anything:
//
//   DATABASE_PATH=data/demo.db npx tsx scripts/seed-demo.ts
//
// Covers are drawn as HTML and rendered to PNG with Playwright's Chromium (`npx playwright install
// chromium` if it is missing).
import { chromium } from "@playwright/test";
import { rmSync } from "node:fs";
import { basename } from "node:path";

const path = process.env.DATABASE_PATH;
// Like scripts/reset-e2e-db.ts: only ever delete a database that is disposable by name.
if (!path || basename(path) !== "demo.db") {
  throw new Error(`DATABASE_PATH must be set to a file named exactly "demo.db" (got ${path ?? "nothing"})`);
}
for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });

const { getDb } = await import("../app/db/client.server");
const schema = await import("../app/db/schema");
const { setUploadCover } = await import("../app/lib/covers.server");

type Status = "want_to_read" | "in_progress" | "read" | "abandoned";
type Book = {
  title: string; author: string; year: number; status?: Status; rating?: number; notes?: string;
  series?: string; position?: number; readAt?: string; color: string; description: string;
};

const books: Book[] = [
  { title: "The Adventure of the Silent Lamplighter", author: "Arthur Conan Doyle", year: 1894, series: "The Baker Street Casebooks", position: 1, status: "read", rating: 4, readAt: "2026-03-02", color: "#3b4a5a", description: "Every lamp on Brook Street goes dark at once, and only one man was holding the ladder." },
  { title: "The Thames Cipher", author: "Arthur Conan Doyle", year: 1896, series: "The Baker Street Casebooks", position: 2, status: "read", rating: 5, readAt: "2026-04-11", color: "#2f5d50", description: "A message chalked on a barge, a missing clerk, and a tide table with one line torn out." },
  { title: "The Case of the Borrowed Hours", author: "Arthur Conan Doyle", year: 1899, series: "The Baker Street Casebooks", position: 3, status: "read", rating: 4, readAt: "2026-06-20", color: "#6b3a2e", description: "A clockmaker swears someone has been stealing time from his shop." },
  { title: "The Ivory Ledger", author: "Arthur Conan Doyle", year: 1902, series: "The Baker Street Casebooks", position: 4, status: "want_to_read", color: "#8a6d3b", description: "An account book that balances perfectly, which is exactly what is wrong with it." },
  { title: "Fogwell's Inheritance", author: "Charles Dickens", year: 1851, series: "The Fogwell Papers", position: 1, status: "read", rating: 5, readAt: "2026-08-14", color: "#4a3b5c", description: "A will read aloud in a room where nobody admits to having known the deceased." },
  { title: "Little Mercy Fogwell", author: "Charles Dickens", year: 1853, series: "The Fogwell Papers", position: 2, status: "in_progress", notes: "Up to chapter 31. Keep track of which Pinch is which.", color: "#7a2e3a", description: "The youngest Fogwell sets out to repay a debt she never owed." },
  { title: "The Debtors of Pinch Lane", author: "Charles Dickens", year: 1856, series: "The Fogwell Papers", position: 3, color: "#35505e", description: "Every house on the lane owes money to the same house on the lane." },
  { title: "Twenty Days Under the Ice", author: "Jules Verne", year: 1873, series: "Voyages Beyond the Map", position: 1, status: "read", rating: 4, readAt: "2026-09-30", color: "#2c5f7c", description: "A steam sledge, a frozen sea, and a compass that points somewhere it shouldn't." },
  { title: "The Clockwork Archipelago", author: "Jules Verne", year: 1876, series: "Voyages Beyond the Map", position: 2, status: "in_progress", color: "#5c6b2e", description: "Islands that move on a timetable, and the engineer who wrote it." },
  { title: "Captain Arrow's Balloon", author: "Jules Verne", year: 1879, series: "Voyages Beyond the Map", position: 3, color: "#9a4b2a", description: "Around the world in a balloon that refuses to come down." },
  { title: "Lady Harcourt's Objection", author: "Jane Austen", year: 1816, status: "read", rating: 5, readAt: "2026-07-04", color: "#7c5a7a", description: "A proposal declined, a proposal reconsidered, and a very long walk to Bath." },
  { title: "The Governess of Greyfell", author: "Charlotte Brontë", year: 1850, status: "want_to_read", color: "#3d3d4f", description: "A house on the moor with one locked room and far too many portraits." },
  { title: "A Mississippi Almanac", author: "Mark Twain", year: 1885, status: "read", rating: 4, readAt: "2026-05-18", color: "#8c6a2f", description: "Tall tales, true tales, and the river pilot who could not tell them apart." },
  { title: "The Importance of Being Punctual", author: "Oscar Wilde", year: 1897, status: "in_progress", color: "#2e6b5e", description: "A comedy of trains missed on purpose." },
  { title: "The Raven's Apprentice", author: "Edgar Allan Poe", year: 1848, status: "abandoned", color: "#1f1f24", description: "The raven takes a pupil. The pupil takes notes." },
  { title: "The Lighthouse Keeper's Daughter", author: "Virginia Woolf", year: 1931, status: "want_to_read", color: "#4f6d8a", description: "One summer, one island, eleven points of view." },
  { title: "Alice and the Clockwork Queen", author: "Lewis Carroll", year: 1890, status: "read", rating: 3, readAt: "2026-02-08", color: "#a0522d", description: "Alice returns, and this time the chess pieces are winding themselves." },
];

const releases = [
  { follow: "The Baker Street Casebooks", title: "The Last Gaslight", author: "Arthur Conan Doyle", date: "2027-03-16" },
  { follow: "Voyages Beyond the Map", title: "The Moon Engineers", author: "Jules Verne", date: "2027-01-12" },
  { follow: "Jane Austen", title: "Mansfield Revisited", author: "Jane Austen", date: "2026-12-15" },
];

function coverHtml(b: Book): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<div id="c" style="width:400px;height:600px;box-sizing:border-box;padding:48px 36px;
    background:${b.color};color:#f5efe2;font-family:Georgia,serif;display:flex;flex-direction:column;
    justify-content:space-between;border:14px solid rgba(255,255,255,0.08)">
    <div style="font-size:40px;line-height:1.15;font-weight:600">${esc(b.title)}</div>
    <div style="border-top:2px solid rgba(245,239,226,0.5);padding-top:18px;font-size:24px;
      letter-spacing:0.08em;text-transform:uppercase">${esc(b.author)}</div></div>`;
}

const db = getDb();
const browser = await chromium.launch();
const page = await browser.newPage();
try {
  const creatorIds = new Map<string, number>();
  const seriesIds = new Map<string, number>();
  const idOf = <T extends { id: number }>(rows: T[]) => rows[0].id;

  for (const [i, b] of books.entries()) {
    const workId = idOf(db.insert(schema.work).values({
      title: b.title, firstPublicationYear: b.year, description: b.description,
    }).returning().all());
    let creatorId = creatorIds.get(b.author);
    if (!creatorId) {
      creatorId = idOf(db.insert(schema.creator).values({ name: b.author }).returning().all());
      creatorIds.set(b.author, creatorId);
    }
    db.insert(schema.workCreator).values({ workId, creatorId }).run();
    if (b.series) {
      let seriesId = seriesIds.get(b.series);
      if (!seriesId) {
        seriesId = idOf(db.insert(schema.series).values({ name: b.series }).returning().all());
        seriesIds.set(b.series, seriesId);
      }
      db.insert(schema.seriesWork).values({ seriesId, workId, position: b.position }).run();
    }
    if (b.status) {
      db.insert(schema.libraryEntry).values({
        workId, status: b.status, rating: b.rating ?? null, notes: b.notes ?? null,
      }).run();
    }
    if (b.readAt) {
      db.insert(schema.consumptionEvent).values({ workId, source: "manual", occurredAt: b.readAt }).run();
    }
    await page.setContent(coverHtml(b));
    setUploadCover(db, workId, await page.locator("#c").screenshot({ type: "png" }), "image/png", Date.now() + i);
  }

  // Spread "Recently changed" over the past weeks instead of one instant.
  const changes = db.$client.prepare("SELECT id FROM library_entry_change ORDER BY id").all() as { id: number }[];
  const stamp = db.$client.prepare("UPDATE library_entry_change SET at = datetime('now', ?, ?) WHERE id = ?");
  for (const [i, { id }] of changes.entries()) {
    stamp.run(`-${(changes.length - i) * 2} days`, `-${i} hours`, id);
  }

  const followIds = new Map<string, number>();
  for (const [name, id] of seriesIds) {
    followIds.set(name, idOf(db.insert(schema.follow).values({ targetType: "series", targetId: id }).returning().all()));
  }
  followIds.set("Jane Austen", idOf(db.insert(schema.follow).values({
    targetType: "creator", targetId: creatorIds.get("Jane Austen")!,
  }).returning().all()));
  for (const r of releases) {
    db.insert(schema.release).values({
      followId: followIds.get(r.follow)!, title: r.title, provider: "openlibrary", providerRef: r.title,
      matchKey: r.title.toLowerCase(), publicationDate: r.date, language: "en",
      rawData: JSON.stringify({ title: r.title, authors: [r.author], publicationDate: r.date }),
    }).run();
  }
  // A good backup an hour ago, so the dashboard doesn't open on the stale-backup warning.
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  db.insert(schema.jobRun).values({
    type: "backup", status: "done", summary: "{}", startedAt: hourAgo, finishedAt: hourAgo,
  }).run();
} finally {
  await browser.close();
}
console.log(`seeded ${books.length} books and ${releases.length} releases into ${path}`);
