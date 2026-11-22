import { Layers } from "lucide-react";
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.series";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { SortLink } from "../components/SortLink";
import { mediaTypeIcon } from "../components/icons";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { cn } from "../lib/cn";
import { nextUpWidget } from "../lib/dashboard.server";
import { listAllSeries } from "../lib/series.server";
import { getSeriesSource } from "../providers/index.server";

const FOLLOW_FILTERS = ["active", "archived", "none"] as const;
/** Not a stored follow status: active follows that have a next book (Now's "See all"). */
const UP_NEXT = "next";

const FOLLOW_FILTER_LABELS: Record<(typeof FOLLOW_FILTERS)[number], string> = {
  active: "active",
  archived: "archived",
  none: "not followed",
};

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const sort = ["name", "mediaType", "workCount", "followStatus"].includes(sortParam ?? "")
    ? (sortParam as "name" | "mediaType" | "workCount" | "followStatus") : undefined;
  const dir = url.searchParams.get("dir") === "desc" ? "desc" : "asc";
  const followParam = url.searchParams.get("follow");
  const followStatus = FOLLOW_FILTERS.includes(followParam as (typeof FOLLOW_FILTERS)[number])
    ? (followParam as (typeof FOLLOW_FILTERS)[number]) : undefined;
  const db = getDb();
  const q = url.searchParams.get("q") ?? undefined;
  if (followParam === UP_NEXT) {
    // Followed series with something to read next: the same rows Now's Up next counts.
    const ids = new Set((await nextUpWidget(db, getSeriesSource(db), Infinity)).map((r) => r.seriesId));
    return { rows: listAllSeries(db, { q, followStatus: "active", sort, dir }).filter((r) => ids.has(r.id)) };
  }
  const rows = listAllSeries(db, { q, followStatus, sort, dir });
  return { rows };
}

export default function SeriesList() {
  const { rows } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <PageHeader title="Series" />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Form method="get" action="/series" className="flex flex-1 flex-wrap gap-2">
          <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search series" className="min-w-48 flex-1" />
          <Select name="follow" defaultValue={sp.get("follow") ?? ""} aria-label="Filter by follow status">
            <option value="">any follow status</option>
            {FOLLOW_FILTERS.map((f) => <option key={f} value={f}>{FOLLOW_FILTER_LABELS[f]}</option>)}
            <option value={UP_NEXT}>up next</option>
          </Select>
          <Button type="submit">Search</Button>
        </Form>
        <Link
          to="/series/new"
          className={cn(
            "inline-flex min-w-10 items-center justify-center gap-1.5 rounded-lg",
            "font-medium transition-transform active:scale-[0.96]",
            "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
            "disabled:pointer-events-none disabled:opacity-50",
            "min-h-10 px-3.5 py-2 text-sm",
            "bg-orange-600 text-white hover:bg-orange-700 focus-visible:outline-orange-600",
          )}
        >
          New series
        </Link>
      </div>
      <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-gray-900 dark:shadow-card-dark">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3"><SortLink col="name" label="Name" basePath="/series" /></th>
              <th className="px-4 py-3"><SortLink col="mediaType" label="Type" basePath="/series" /></th>
              <th className="px-4 py-3"><SortLink col="workCount" label="Works" basePath="/series" /></th>
              <th className="px-4 py-3"><SortLink col="followStatus" label="Follow status" basePath="/series" /></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {rows.map((r) => {
              const TypeIcon = mediaTypeIcon(r.mediaType);
              return (
                <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-2"><Link to={`/series/${r.id}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.name}</Link></td>
                  <td className="px-4 py-2">
                    <span className="inline-flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                      <TypeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {r.mediaType}
                    </span>
                  </td>
                  <td className="px-4 py-2 tabular-nums">{r.workCount}</td>
                  <td className="px-4 py-2">
                    {r.followStatus ? <Badge tone={r.followStatus}>{r.followStatus}</Badge> : <span className="text-gray-400">not followed</span>}
                    {/* Only for follows you are actively watching: the question this answers is
                        "which of the series I am keeping up with still have something left",
                        so an archived or unfollowed series showing a count would be noise. */}
                    {r.followStatus === "active" && r.unreadCount > 0 ? (
                      <> <Badge tone="neutral">{r.unreadCount} unread</Badge></>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? <EmptyState icon={Layers} message="No series found." className="mt-4" /> : null}
    </div>
  );
}
