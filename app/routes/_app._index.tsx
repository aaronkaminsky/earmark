import type { ReactNode } from "react";
import { Link, redirect, useLoaderData, useLocation } from "react-router";
import type { Route } from "./+types/_app._index";
import { Badge } from "../components/Badge";
import { BackupNotice } from "../components/BackupNotice";
import { PageHeader } from "../components/PageHeader";
import { ReadingList } from "../components/ReadingList";
import { ReleaseCheckNotice } from "../components/ReleaseCheck";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { backupHealth } from "../lib/backup.server";
import { readingNow, recentlyChanged, recentWantToRead } from "../lib/dashboard.server";
import { maybeStartBackgroundReleaseCheck, releaseCheckState } from "../lib/releases.server";
import { getProviders, getSeriesSource } from "../providers/index.server";

/** The library page's own query params. Any of them on `/` is an old library link. */
export const LIBRARY_QUERY_PARAMS = ["q", "status", "type", "sort", "dir", "removed"] as const;

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  if (LIBRARY_QUERY_PARAMS.some((p) => url.searchParams.has(p))) throw redirect(`/library${url.search}`);
  const db = getDb();
  maybeStartBackgroundReleaseCheck(db, getProviders(db), getSeriesSource(db));
  return {
    backup: backupHealth(db),
    releaseCheck: releaseCheckState(db),
    reading: readingNow(db),
    onYourList: recentWantToRead(db),
    recent: recentlyChanged(db),
  };
}

const LINK = "hover:text-orange-700 dark:hover:text-orange-400";

function Section({ id, title, action, children }: { id?: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id ?? title}-heading`} className="mb-8">
      <div className="flex items-baseline justify-between border-b border-gray-200 pb-1.5 dark:border-gray-800">
        <h2 id={`${id ?? title}-heading`} className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export default function Now() {
  const { backup, releaseCheck, reading, onYourList, recent } = useLoaderData<typeof loader>();
  const location = useLocation();
  return (
    <div className="max-w-3xl">
      <PageHeader title="Now" />
      <BackupNotice health={backup} />
      <ReleaseCheckNotice state={releaseCheck} />

      <Section title="Reading">
        <ReadingList key={location.key} rows={reading} />
      </Section>

      <Section id="up-next" title="Up next">
        {null}
      </Section>

      {onYourList.length ? (
        <Section
          title="On your list"
          action={<Link to="/library?status=want_to_read" className={`text-xs text-gray-500 dark:text-gray-400 ${LINK}`}>See all</Link>}
        >
          <ul className="divide-y divide-gray-200 text-sm dark:divide-gray-800">
            {onYourList.map((w) => (
              <li key={w.workId} className="py-2">
                <Link to={`/works/${w.workId}`} className={`font-serif ${LINK}`}>{w.title}</Link>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title="Recently changed">
        {recent.length ? (
          <ul className="divide-y divide-gray-200 text-sm dark:divide-gray-800">
            {recent.map((r) => (
              <li key={r.workId} className="flex flex-wrap items-center gap-2 py-2">
                <Link to={`/works/${r.workId}`} className={`font-serif ${LINK}`}>{r.title}</Link>
                <Badge tone={r.status}>{r.status}</Badge>
                <span className="ml-auto text-xs text-gray-500 tabular-nums dark:text-gray-400">
                  {r.change === "added" ? "added" : "changed"} {r.at.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-3 text-sm text-gray-500 dark:text-gray-400">Nothing yet.</p>
        )}
      </Section>
    </div>
  );
}
