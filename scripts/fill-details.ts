import { getDb } from "../app/db/client.server";
import { dueForDetails, fillDetails, type FillResult } from "../app/lib/book-details.server";
import { getProviders, getSeriesSource } from "../app/providers/index.server";

// `npm run fill-details`: plots, tags and page counts for every book that lacks a plot or was never looked up.
// `-- --dry-run` looks everything up and reports, but changes no book. Answers are cached, so the real run that
// follows is quick, and re-running after an interruption carries on.
const dryRun = process.argv.includes("--dry-run");
const ATTEMPTS = 5;
const WAIT_MS = 60_000;

const db = getDb();
const sources = { providers: getProviders(db), seriesSource: getSeriesSource(db) };
if (!sources.seriesSource) console.log("HARDCOVER_API_TOKEN is not set, so only Open Library is used.");

const now = new Date();
const total = dueForDetails(db, { now, retryAll: true }).length;
console.log(`${total} books to look up${dryRun ? " (dry run: nothing will be changed)" : ""}. This can take 15 minutes.`);

const sum = { looked: 0, hardcover: 0, openlibrary: 0, tags: 0, pages: 0, ratings: 0 };
const samples: FillResult["samples"] = [];
let failed: string[] = [];
let books = dueForDetails(db, { now, retryAll: true });
for (let attempt = 1; books.length; ) {
  const r = await fillDetails(db, sources, books.slice(0, 50), { now, dryRun });
  if (r.failed.length) {
    failed = r.failed;
    if (attempt++ >= ATTEMPTS) break;
    console.log(`A source failed (${r.failed.join("; ")}). Trying again in a minute.`);
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    continue; // the same 50: what already answered is cached
  }
  failed = [];
  attempt = 1;
  sum.looked += r.looked;
  sum.hardcover += r.plots.hardcover;
  sum.openlibrary += r.plots.openlibrary;
  sum.tags += r.tags;
  sum.pages += r.pages;
  sum.ratings += r.ratings;
  samples.push(...r.samples);
  books = books.slice(50);
  console.log(`${total - books.length} of ${total}`);
}

const share = (n: number) => `${n} (${sum.looked ? Math.round((n / sum.looked) * 100) : 0}%)`;
console.log(`\nLooked up: ${sum.looked}`);
console.log(`Plot:      ${share(sum.hardcover + sum.openlibrary)}: ${sum.hardcover} from Hardcover, ${sum.openlibrary} from Open Library`);
console.log(`Tags:      ${share(sum.tags)}\nPages:     ${share(sum.pages)}\nRating:    ${share(sum.ratings)}`);
if (dryRun) {
  console.log("\nA sample of the plots:");
  const step = Math.max(1, Math.floor(samples.length / 20));
  for (const s of samples.filter((_, i) => i % step === 0).slice(0, 20)) {
    console.log(`\n${s.title} [${s.source}]\n  ${s.plot.replace(/\s+/g, " ").slice(0, 200)}`);
  }
}
if (failed.length) {
  console.error(`\nStopped early: ${failed.join("; ")}. Run it again later to carry on.`);
  process.exitCode = 1;
}
