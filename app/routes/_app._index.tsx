import { eq } from "drizzle-orm";
import { Search } from "lucide-react";
import { Form, Link, redirect, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app._index";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { CoverThumb } from "../components/CoverThumb";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { BackupNotice } from "../components/BackupNotice";
import { ReleaseCheckNotice } from "../components/ReleaseCheck";
import { Select } from "../components/Select";
import { SortLink } from "../components/SortLink";
import { mediaTypeIcon } from "../components/icons";
import { getDb } from "../db/client.server";
import { series } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { backupHealth } from "../lib/backup.server";
import { findDuplicateWorkGroups, mergeWorks } from "../lib/catalog.server";
import { nextUpWidget, recentWantToRead } from "../lib/dashboard.server";
import { setSeriesFollowStatus, suggestedFollows, suppressSeriesSuggestion } from "../lib/follows.server";
import {
  lastReleaseCheckAt, latestNewReleases, maybeStartBackgroundReleaseCheck, newReleaseCount, releaseCheckState,
} from "../lib/releases.server";
import { searchLibrary } from "../lib/search.server";
import { getProviders, getSeriesSource } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const seriesSource = getSeriesSource(db);
  maybeStartBackgroundReleaseCheck(db, getProviders(db), seriesSource);
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const dirParam = url.searchParams.get("dir");
  const sort = ["title", "author", "series", "updated"].includes(sortParam ?? "") ? (sortParam as "title" | "author" | "series" | "updated") : undefined;
  const dir = dirParam === "asc" || dirParam === "desc" ? dirParam : undefined;
  const rows = searchLibrary(db, {
    q: url.searchParams.get("q") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
    mediaType: url.searchParams.get("type") ?? undefined,
    sort,
    dir,
  });
  return {
    rows,
    widgets: {
      nextUp: await nextUpWidget(db, seriesSource),
      releases: { count: newReleaseCount(db), latest: latestNewReleases(db), lastCheckedAt: lastReleaseCheckAt(db) },
      releaseCheck: releaseCheckState(db),
      backup: backupHealth(db),
      suggestions: suggestedFollows(db),
      wantToRead: recentWantToRead(db),
      duplicates: findDuplicateWorkGroups(db),
    },
  };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const db = getDb();

  if (intent === "merge_duplicate_work") {
    const targetId = Number(form.get("targetId"));
    const sourceIds = String(form.get("sourceIds") ?? "").split(",").map(Number);
    if (!Number.isInteger(targetId) || !sourceIds.length || sourceIds.some((n) => !Number.isInteger(n))) {
      throw new Response("bad work", { status: 400 });
    }
    try {
      db.transaction(() => {
        for (const sourceId of sourceIds) mergeWorks(db, targetId, sourceId);
      });
    } catch {
      throw new Response("work not found", { status: 404 });
    }
    return redirect("/");
  }

  const seriesId = Number(form.get("seriesId"));
  if (!Number.isInteger(seriesId)) throw new Response("bad series", { status: 400 });
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  if (!s) throw new Response("series not found", { status: 404 });
  if (intent === "follow") setSeriesFollowStatus(db, seriesId, "active");
  else if (intent === "dismiss") suppressSeriesSuggestion(db, seriesId);
  else throw new Response("bad intent", { status: 400 });
  return redirect("/");
}

export default function Library() {
  const { rows, widgets } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <PageHeader title="Library" />
      <BackupNotice health={widgets.backup} />
      <ReleaseCheckNotice state={widgets.releaseCheck} />
      {sp.get("removed") ? (
        <p role="status" className="mb-4 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800 dark:bg-green-950 dark:text-green-200">
          Removed "{sp.get("removed")}"
        </p>
      ) : null}
      <Form method="get" action="/" className="mb-6 flex flex-wrap gap-2">
        <Input
          name="q" defaultValue={sp.get("q") ?? ""}
          placeholder="Search title, author, series, notes" className="min-w-48 flex-1"
        />
        <Select name="status" defaultValue={sp.get("status") ?? ""}>
          <option value="">any status</option>
          {["want_to_read", "in_progress", "read", "abandoned", "excluded"].map((s) => <option key={s}>{s}</option>)}
        </Select>
        <Select name="type" defaultValue={sp.get("type") ?? ""}>
          <option value="">any type</option>
          {["book", "movie", "tv", "podcast"].map((t) => <option key={t}>{t}</option>)}
        </Select>
        <Button type="submit">Search</Button>
      </Form>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {widgets.nextUp.length ? (
          <Card>
            <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Next up</h2>
            <ul className="space-y-1.5 text-sm">
              {widgets.nextUp.map((n) => {
                const to = n.workId != null ? `/works/${n.workId}` : `/series/${n.seriesId}`;
                const seriesLink = (
                  <Link to={`/series/${n.seriesId}`} className="text-gray-500 hover:text-orange-600 dark:text-gray-400 dark:hover:text-orange-400">{n.seriesName}</Link>
                );
                return n.kind === "also" ? (
                  <li key={`also-${n.seriesId}`} className="text-gray-500 dark:text-gray-400">
                    <Link to={to} className="hover:text-orange-600 dark:hover:text-orange-400">{n.title}</Link>
                    {" — "}{seriesLink} ({n.groupName})
                  </li>
                ) : (
                  <li key={`main-${n.seriesId}`}>
                    <Link to={to} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{n.title}</Link>
                    {" — "}{seriesLink}
                  </li>
                );
              })}
            </ul>
          </Card>
        ) : null}
        {widgets.releases.count > 0 ? (
          <Card>
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
              <Link to="/releases" className="hover:text-orange-600 dark:hover:text-orange-400">New releases</Link>
              <Badge tone="accent">{widgets.releases.count}</Badge>
            </h2>
            <ul className="space-y-1.5 text-sm">
              {widgets.releases.latest.map((r) => (
                <li key={r.id}>{r.title} — <span className="text-gray-500 dark:text-gray-400">{r.targetName}</span></li>
              ))}
            </ul>
          </Card>
        ) : null}
        {widgets.suggestions.length ? (
          <Card>
            <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Suggested follows</h2>
            <ul className="space-y-1.5 text-sm">
              {widgets.suggestions.map((s) => (
                <li key={s.seriesId} className="space-y-1.5">
                  <div>
                    <Link to={`/series/${s.seriesId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{s.name}</Link>
                    {" "}<span className="text-gray-500 dark:text-gray-400">({s.readCount} read)</span>
                  </div>
                  <Form method="post" className="flex gap-1">
                    <input type="hidden" name="seriesId" value={s.seriesId} />
                    <Button name="intent" value="follow" type="submit" variant="secondary" size="sm">Follow</Button>
                    <Button name="intent" value="dismiss" type="submit" variant="secondary" size="sm">Dismiss</Button>
                  </Form>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        {widgets.wantToRead.length ? (
          <Card>
            <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
              <Link to="/?status=want_to_read" className="hover:text-orange-600 dark:hover:text-orange-400">Want to read</Link>
            </h2>
            <ul className="space-y-1.5 text-sm">
              {widgets.wantToRead.map((w) => (
                <li key={w.workId}><Link to={`/works/${w.workId}`} className="hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link></li>
              ))}
            </ul>
          </Card>
        ) : null}
        {widgets.duplicates.length ? (
          <Card>
            <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">Possible duplicate books</h2>
            <ul className="space-y-3 text-sm">
              {widgets.duplicates.map((g) => (
                <li key={g.key} className="space-y-1.5">
                  {g.works.map((w) => (
                    <div key={w.id} className="flex items-center justify-between gap-2">
                      <Link to={`/works/${w.id}`} className="hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
                      <Form method="post">
                        <input type="hidden" name="intent" value="merge_duplicate_work" />
                        <input type="hidden" name="targetId" value={w.id} />
                        <input
                          type="hidden" name="sourceIds"
                          value={g.works.filter((o) => o.id !== w.id).map((o) => o.id).join(",")}
                        />
                        <Button type="submit" variant="secondary" size="sm">Keep this one</Button>
                      </Form>
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>

      <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-gray-900 dark:shadow-card-dark">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3"></th>
              <th className="px-4 py-3"><SortLink col="title" label="Title" basePath="/" /></th>
              <th className="px-4 py-3"><SortLink col="author" label="Creator" basePath="/" /></th>
              <th className="px-4 py-3"><SortLink col="series" label="Series" basePath="/" /></th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Rating</th>
              <th className="px-4 py-3"><SortLink col="updated" label="Updated" basePath="/" /></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {rows.map((r) => {
              const TypeIcon = mediaTypeIcon(r.mediaType);
              return (
                <tr key={r.workId} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-2"><CoverThumb coverUrl={r.coverUrl} mediaType={r.mediaType} /></td>
                  <td className="px-4 py-2"><Link to={`/works/${r.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.title}</Link></td>
                  <td className="px-4 py-2 text-gray-600 dark:text-gray-400">
                    {r.authors.map((name, i) => (
                      <span key={i}>
                        {i > 0 ? ", " : ""}
                        <Link to={`/?q=${encodeURIComponent(name)}`} className="hover:text-orange-600 dark:hover:text-orange-400">{name}</Link>
                      </span>
                    ))}
                  </td>
                  <td className="px-4 py-2">
                    {r.seriesId ? <Link to={`/series/${r.seriesId}`} className="hover:text-orange-600 dark:hover:text-orange-400">{r.seriesName}</Link> : <span className="text-gray-400">—</span>}
                  </td>
                  <td className="px-4 py-2">
                    <span className="inline-flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                      <TypeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {r.mediaType}
                    </span>
                  </td>
                  <td className="px-4 py-2"><Badge tone={r.status}>{r.status}</Badge></td>
                  <td className="px-4 py-2 tabular-nums">{r.rating ?? ""}</td>
                  <td className="px-4 py-2 text-gray-500 dark:text-gray-400">{r.updatedAt.slice(0, 10)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? <EmptyState icon={Search} message="No matches." className="mt-4" /> : null}
    </div>
  );
}
