import { Layers } from "lucide-react";
import { Form, Link, redirect, useLoaderData, useLocation, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.series";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { RowMenu } from "../components/RowMenu";
import { SettledLine } from "../components/SettledLine";
import { Select } from "../components/Select";
import { ElsewhereNote } from "../components/SideSwitch";
import { SortLink } from "../components/SortLink";
import { mediaTypeIcon } from "../components/icons";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { series } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { viewOf } from "../lib/side.server";
import { cn } from "../lib/cn";
import { nextUpWidget } from "../lib/dashboard.server";
import { followOrUndo } from "../lib/cleanup-actions.server";
import { FOLLOW_STATUSES } from "../lib/follows.server";
import { isSeriesType, isWatching, mediaTypeLabel, SERIES_TYPES } from "../lib/media";
import { newReleasesBySeries } from "../lib/releases.server";
import { listAllSeries } from "../lib/series.server";
import { seriesFamilies } from "../lib/series-type.server";
import { followLabel } from "../lib/settled";
import { useSettled } from "../lib/use-settled";
import { getSeriesSource } from "../providers/index.server";
import { pageTitle } from "../lib/page-title";

const FOLLOW_FILTERS = ["active", "archived", "none"] as const;
/** Not a stored follow status: active follows that have a next book (Now's "See all"). */
const UP_NEXT = "next";

const FOLLOW_FILTER_LABELS: Record<(typeof FOLLOW_FILTERS)[number], string> = {
  active: "active",
  archived: "archived / no longer following",
  none: "not followed",
};

/** What a row's menu offers. Shows and films are followed or not; a series of books is archived. */
const followAction = (status: string | null, watching: boolean) =>
  status === "active" ? (watching ? "Stop following" : "Archive") : status === "archived" ? (watching ? "Follow again" : "Resume watching") : "Follow";

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  if (form.get("intent") !== "set_follow") throw new Response("Unknown intent", { status: 400 });
  const idRaw = String(form.get("seriesId") ?? "");
  const status = String(form.get("status") ?? "");
  if (!/^[1-9]\d*$/.test(idRaw)) throw new Response("Bad series id", { status: 400 });
  if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) throw new Response("Bad status", { status: 400 });
  const db = getDb();
  const seriesId = Number(idRaw);
  const s = db.select({ id: series.id, name: series.name }).from(series).where(eq(series.id, seriesId)).get();
  if (!s) throw new Response("Series not found", { status: 404 });
  followOrUndo(db, s, status as (typeof FOLLOW_STATUSES)[number]);
  const returnTo = form.get("returnTo");
  return redirect("/series" + (typeof returnTo === "string" && returnTo.startsWith("?") ? returnTo : ""));
}

export const meta = () => pageTitle("Series");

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
  const withNew = <T extends { id: number; followStatus: string | null }>(list: T[]) => {
    const news = newReleasesBySeries(db);
    const watching = new Set(seriesFamilies(db).filter((s) => s.family === "watching").map((s) => s.id));
    return list.map((r) => ({ ...r, watching: watching.has(r.id), newCount: r.followStatus === "active" ? (news.get(r.id) ?? 0) : 0 }));
  };
  const q = url.searchParams.get("q") ?? undefined;
  const typeParam = url.searchParams.get("type");
  const mediaType = isSeriesType(typeParam) ? typeParam : undefined;
  let list = listAllSeries(db, { q, followStatus: followParam === UP_NEXT ? "active" : followStatus, mediaType, sort, dir });
  if (followParam === UP_NEXT) {
    // Followed series with something to read next: the same rows Now's Up next counts.
    const ids = new Set((await nextUpWidget(db, getSeriesSource(db), Infinity)).map((r) => r.seriesId));
    list = list.filter((r) => ids.has(r.id));
  }
  const { rows, elsewhere } = (await viewOf(db, request)).pick(list, (r, has) => has("series", r.id));
  return { rows: withNew(rows), elsewhere };
}

export default function SeriesList() {
  const { rows, elsewhere } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const { search } = useLocation();
  const { items, settle } = useSettled(rows, (r) => String(r.id), search);
  return (
    <div>
      <PageHeader title="Series" />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Form method="get" action="/series" className="flex flex-1 flex-wrap gap-2">
          <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search series" aria-label="Search series" className="min-w-48 flex-1" />
          <Select name="follow" defaultValue={sp.get("follow") ?? ""} aria-label="Filter by follow status">
            <option value="">any follow status</option>
            {FOLLOW_FILTERS.map((f) => <option key={f} value={f}>{FOLLOW_FILTER_LABELS[f]}</option>)}
            <option value={UP_NEXT}>up next</option>
          </Select>
          <Select name="type" defaultValue={sp.get("type") ?? ""} aria-label="Type">
            <option value="">any type</option>
            {SERIES_TYPES.map((t) => <option key={t} value={t}>{mediaTypeLabel(t)}</option>)}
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
              <th className="px-4 py-3" aria-label="Actions" />
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {items.map((i) => {
              if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} columns={5} to={`/series/${i.key}`} />;
              const r = i.row;
              const TypeIcon = mediaTypeIcon(r.mediaType);
              return (
                <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-2"><Link to={`/series/${r.id}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.name}</Link>
                    {r.newCount > 0 ? <> <Badge tone="accent">{r.newCount} new</Badge></> : null}
                  </td>
                  <td className="px-4 py-2">
                    <span className="inline-flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                      <TypeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {mediaTypeLabel(r.mediaType)}
                    </span>
                  </td>
                  <td className="px-4 py-2 tabular-nums">{r.workCount}</td>
                  <td className="px-4 py-2">
                    {r.followStatus ? <Badge tone={r.followStatus}>{r.followStatus === "archived" && r.watching ? "no longer following" : r.followStatus}</Badge> : <span className="text-gray-500 dark:text-gray-400">not followed</span>}
                    {/* Only for follows you are actively watching: the question this answers is
                        "which of the series I am keeping up with still have something left",
                        so an archived or unfollowed series showing a count would be noise. */}
                    {r.followStatus === "active" && r.unreadCount > 0 ? (
                      <> <Badge tone="neutral">{`${r.mainUnreadCount} ${isWatching(r.mediaType) ? "unwatched" : "unread"}${r.mainUnreadCount !== r.unreadCount ? ` (${r.unreadCount} total)` : ""}`}</Badge></>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <RowMenu label={`Actions for ${r.name}`}>
                      <Form
                        method="post" preventScrollReset
                        // With no follow filter the row stays, and shows the change itself.
                        onSubmit={() => { if (sp.get("follow")) settle([r], followLabel(r.name, r.followStatus === "active" ? "archived" : "active", r.watching)); }}
                      >
                        <input type="hidden" name="intent" value="set_follow" />
                        <input type="hidden" name="seriesId" value={r.id} />
                        <input type="hidden" name="status" value={r.followStatus === "active" ? "archived" : "active"} />
                        <input type="hidden" name="returnTo" value={search} />
                        <Button type="submit" variant="secondary" size="sm">
                          {followAction(r.followStatus, r.watching)}
                        </Button>
                      </Form>
                    </RowMenu>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {items.length === 0 ? <EmptyState icon={Layers} message="No series found." className="mt-4" /> : null}
      <ElsewhereNote elsewhere={elsewhere} className="mt-4 text-center" />
    </div>
  );
}
