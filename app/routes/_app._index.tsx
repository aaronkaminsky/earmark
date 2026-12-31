import type { ReactNode } from "react";
import { data, Link, redirect, useLoaderData, useLocation } from "react-router";
import type { Route } from "./+types/_app._index";
import { Badge } from "../components/Badge";
import { BackupNotice } from "../components/BackupNotice";
import { NotifyNotice } from "../components/NotifyNotice";
import { PageHeader } from "../components/PageHeader";
import { ElsewhereNote } from "../components/SideSwitch";
import { ReadingList } from "../components/ReadingList";
import { ReleaseCheckNotice } from "../components/ReleaseCheck";
import { UpNextList } from "../components/UpNextList";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import type { Side } from "../lib/side";
import { viewOf, type SideView } from "../lib/side.server";
import { backupHealth } from "../lib/backup.server";
import { NOTIFY_STALE_HOURS } from "../lib/backup-health";
import { leadCreators, seriesLeadCreators } from "../lib/creators.server";
import { borrowSearchUrl, ntfyConfig } from "../lib/config.server";
import { nextUpWidget, readingNow, RECENT_LIMIT, recentlyChanged } from "../lib/dashboard.server";
import { maybeStartBackgroundReleaseCheck, newReleasesBySeries, releaseCheckState } from "../lib/releases.server";
import { hardcoverErrorMessage } from "../lib/hardcover-link.server";
import { isWatching } from "../lib/media";
import { statusWord } from "../lib/status-label";
import { jobHealth } from "../lib/job-health.server";
import { describeChange } from "../lib/now";
import { formatWhen } from "../lib/when";
import { addSeriesMember, CompareError } from "../lib/series-compare.server";
import { getProviders, getScreenSource, getSeriesSource } from "../providers/index.server";
import { pageTitle } from "../lib/page-title";

/** The library page's own query params. Any of them on `/` is an old library link. */
export const LIBRARY_QUERY_PARAMS = ["q", "status", "type", "priority", "sort", "dir", "removed"] as const;

export const meta = () => pageTitle("Now");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  if (LIBRARY_QUERY_PARAMS.some((p) => url.searchParams.has(p))) throw redirect(`/library${url.search}`);
  const db = getDb();
  const source = getSeriesSource(db);
  maybeStartBackgroundReleaseCheck(db, getProviders(db), source, getScreenSource(db));
  const view = await viewOf(db, request);
  const byWork = (r: { workId: number }, has: SideView["has"]) => has("work", r.workId);
  const next = view.pick(await nextUpWidget(db, source, Infinity), (r, has) => (r.workId === null ? r.seriesId !== null && has("series", r.seriesId) : has("work", r.workId)));
  const all = next.rows;
  const reading = view.pick(readingNow(db), byWork);
  const newCounts = newReleasesBySeries(db);
  const byBook = leadCreators(db, all.flatMap((r) => r.workId ?? []));
  const bySeries = seriesLeadCreators(db, all.flatMap((r) => (r.workId == null ? r.seriesId ?? [] : [])));
  return {
    side: view.side,
    upNext: { rows: all.map((r) => ({ ...r, creator: r.workId != null ? byBook.get(r.workId) : bySeries.get(r.seriesId!), newCount: r.seriesId == null ? 0 : newCounts.get(r.seriesId) ?? 0 })), total: all.length, elsewhere: next.elsewhere },
    backup: backupHealth(db),
    notify: ntfyConfig() ? jobHealth(db, "notify", NOTIFY_STALE_HOURS) : null,
    releaseCheck: releaseCheckState(db),
    reading: reading.rows, readingElsewhere: reading.elsewhere,
    recent: view.side === "both" ? recentlyChanged(db) : view.pick(recentlyChanged(db, -1), byWork).rows.slice(0, RECENT_LIMIT),
    borrowUrl: borrowSearchUrl(),
  };
}

const CANT_ADD = "That book can't be added.";

/** Up next's "Add to want to read" for a book only Hardcover lists: the series page's add-missing path. */
export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  if (String(form.get("intent")) !== "want_series_member") throw new Response("bad intent", { status: 400 });
  const seriesId = Number(form.get("seriesId"));
  const bookId = String(form.get("bookId") ?? "");
  if (!Number.isInteger(seriesId) || seriesId <= 0 || !bookId) return data({ error: CANT_ADD }, { status: 400 });
  const db = getDb();
  const source = getSeriesSource(db);
  if (!source) return data({ error: "Hardcover is not configured." }, { status: 400 });
  try {
    await addSeriesMember(db, source, seriesId, bookId, "want_to_read");
  } catch (e) {
    if (e instanceof CompareError) return data({ error: e.userFacing ? e.message : CANT_ADD }, { status: 400 });
    if (e instanceof Response) throw e;
    // A row built from an old cache makes this a live Hardcover call: say what failed, as the series page does.
    console.error("want_series_member failed:", e);
    return data({ error: hardcoverErrorMessage(e) }, { status: 400 });
  }
  return { ok: true as const };
}

/** As on the book page: a dropped connection shows on the row instead of the error page. */
export async function clientAction({ serverAction }: Route.ClientActionArgs) {
  try {
    return await serverAction();
  } catch {
    return { error: "Couldn't save. Check your connection and try again." };
  }
}

/** The heading over what is in progress: books are read, films and seasons watched. */
const underway = (rows: { mediaType: string }[], side: Side) => {
  if (!rows.length && side === "screen") return "Watching";
  const watching = rows.filter((r) => isWatching(r.mediaType)).length;
  return watching === 0 ? "Reading" : watching === rows.length ? "Watching" : "Reading and watching";
};

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";

function Section({ id, title, action, children }: { id?: string; title: string; action?: ReactNode; children: ReactNode }) {
  const headingId = `${id ?? title.toLowerCase().replace(/\s+/g, "-")}-heading`;
  return (
    <section id={id} aria-labelledby={headingId} className="mb-8">
      <div className="flex items-baseline justify-between border-b border-gray-200 pb-1.5 dark:border-gray-800">
        <h2 id={headingId} className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export default function Now() {
  const { side, backup, notify, releaseCheck, reading, readingElsewhere, upNext, recent, borrowUrl } = useLoaderData<typeof loader>();
  const location = useLocation();
  return (
    <div className="max-w-3xl">
      <PageHeader title="Now" />
      <BackupNotice health={backup} />
      <NotifyNotice health={notify} />
      <ReleaseCheckNotice state={releaseCheck} />

      <Section title={underway(reading, side)}>
        <ReadingList key={location.key} rows={reading} />
        <ElsewhereNote elsewhere={readingElsewhere} className="pb-3" />
      </Section>

      <Section id="up-next" title="Up next">
        <UpNextList rows={upNext.rows} borrowUrl={borrowUrl} />
        <ElsewhereNote elsewhere={upNext.elsewhere} className="pb-3" />
      </Section>

      <Section title="Recently changed">
        {recent.length ? (
          <ul className="divide-y divide-gray-200 text-sm dark:divide-gray-800">
            {recent.map((r) => {
              const { text, badge } = describeChange(r);
              const when = formatWhen(r.at);
              return (
                <li key={r.workId} className="flex flex-wrap items-center gap-2 py-2">
                  <Link to={`/works/${r.workId}`} className={`font-serif ${LINK}`}>{r.title}</Link>
                  <span className="text-xs text-gray-500 dark:text-gray-400">{text}</span>
                  {badge ? <Badge tone={r.status}>{statusWord(r.status, r.mediaType ?? "book", "title")}</Badge> : null}
                  <time
                    dateTime={when.iso} title={when.full} suppressHydrationWarning
                    className="ml-auto text-xs text-gray-500 tabular-nums dark:text-gray-400"
                  >
                    {when.short}
                  </time>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="py-3 text-sm text-gray-500 dark:text-gray-400">Nothing yet.</p>
        )}
      </Section>
    </div>
  );
}
