import { ExternalLink, Search } from "lucide-react";
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.library";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { CoverThumb } from "../components/CoverThumb";
import { ElsewhereNote } from "../components/SideSwitch";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { SortLink } from "../components/SortLink";
import { mediaTypeIcon } from "../components/icons";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { borrowSearchUrl } from "../lib/config.server";
import { leadCreators } from "../lib/creators.server";
import { viewOf } from "../lib/side.server";
import { MEDIA_TYPES, isWatching, mediaTypeLabel } from "../lib/media";
import { statusWord } from "../lib/status-label";
import { searchLibrary } from "../lib/search.server";
import { PRIORITIES, PRIORITY_LABEL } from "../lib/priority";
import { pageTitle } from "../lib/page-title";
import { borrowLink } from "../lib/work-page";

const PAGE = 100;
const MORE = "inline-flex min-h-10 items-center font-medium text-orange-700 hover:underline dark:text-orange-400";

export const meta = () => pageTitle("Library");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const dirParam = url.searchParams.get("dir");
  const sort = ["title", "author", "series", "updated"].includes(sortParam ?? "") ? (sortParam as "title" | "author" | "series" | "updated") : undefined;
  const dir = dirParam === "asc" || dirParam === "desc" ? dirParam : undefined;
  const { rows, elsewhere } = (await viewOf(db, request)).pick(searchLibrary(db, {
    q: url.searchParams.get("q") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
    mediaType: url.searchParams.get("type") ?? undefined,
    priority: url.searchParams.get("priority") ?? undefined,
    sort,
    dir,
  }), (r, has) => has("work", r.workId));
  // Every row drawn at once is slow on a phone, so a long list comes 100 at a time.
  const show = url.searchParams.get("show");
  const limit = show === "all" ? rows.length : Math.max(PAGE, Math.floor(Number(show)) || PAGE);
  const shown = rows.slice(0, limit);
  const wanted = shown.filter((r) => r.status === "want_to_read" && !isWatching(r.mediaType));
  const by = leadCreators(db, wanted.map((r) => r.workId));
  const template = borrowSearchUrl();
  const borrow = Object.fromEntries(wanted.map((r) => [r.workId, borrowLink(r.title, by.get(r.workId), template)]));
  return { rows: shown, borrow, total: rows.length, elsewhere };
}

export default function Library() {
  const { rows, borrow, total, elsewhere } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  const showing = (show: string) => {
    const next = new URLSearchParams(sp);
    next.set("show", show);
    return `/library?${next}`;
  };
  return (
    <div>
      <PageHeader title="Library" />
      <Form method="get" action="/library" className="mb-6 flex flex-wrap gap-2">
        <Input
          name="q" defaultValue={sp.get("q") ?? ""}
          placeholder="Search title, author, series, notes" aria-label="Search your library" className="min-w-48 flex-1"
        />
        <Select name="status" defaultValue={sp.get("status") ?? ""} aria-label="Status">
          <option value="">any status</option>
          {["want_to_read", "in_progress", "read", "abandoned", "excluded"].map((s) => <option key={s} value={s}>{statusWord(s, "book", "title")}</option>)}
        </Select>
        <Select name="type" defaultValue={sp.get("type") ?? ""} aria-label="Type">
          <option value="">any type</option>
          {MEDIA_TYPES.map((t) => <option key={t} value={t}>{mediaTypeLabel(t)}</option>)}
        </Select>
        <Select name="priority" defaultValue={sp.get("priority") ?? ""} aria-label="Priority">
          <option value="">any priority</option>
          {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
          <option value="none">Normal</option>
        </Select>
        <Button type="submit">Search</Button>
      </Form>

      <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-gray-900 dark:shadow-card-dark">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3"></th>
              <th className="px-4 py-3"><SortLink col="title" label="Title" basePath="/library" /></th>
              <th className="px-4 py-3"><SortLink col="author" label="Creator" basePath="/library" /></th>
              <th className="px-4 py-3"><SortLink col="series" label="Series" basePath="/library" /></th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Rating</th>
              <th className="px-4 py-3"><SortLink col="updated" label="Updated" basePath="/library" /></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {rows.map((r) => {
              const TypeIcon = mediaTypeIcon(r.mediaType);
              return (
                <tr key={r.workId} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-2"><CoverThumb coverUrl={r.coverUrl} mediaType={r.mediaType} /></td>
                  <td className="px-4 py-2">
                    <Link to={`/works/${r.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.title}</Link>
                    {borrow[r.workId] ? (
                      <a
                        href={borrow[r.workId]} target="_blank" rel="noreferrer" aria-label={`Borrow ${r.title}`}
                        className="flex w-fit items-center py-1 gap-1 text-xs text-gray-600 hover:text-orange-700 dark:text-gray-300 dark:hover:text-orange-400"
                      >
                        Borrow<ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 text-gray-600 dark:text-gray-400">
                    {r.authors.map((name, i) => (
                      <span key={i}>
                        {i > 0 ? ", " : ""}
                        <Link to={`/library?q=${encodeURIComponent(name)}`} className="hover:text-orange-600 dark:hover:text-orange-400">{name}</Link>
                      </span>
                    ))}
                  </td>
                  <td className="px-4 py-2">
                    {r.seriesId ? <Link to={`/series/${r.seriesId}`} className="hover:text-orange-600 dark:hover:text-orange-400">{r.seriesName}</Link> : <span className="text-gray-500 dark:text-gray-400">—</span>}
                  </td>
                  <td className="px-4 py-2">
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-gray-600 dark:text-gray-400">
                      <TypeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {mediaTypeLabel(r.mediaType)}
                    </span>
                  </td>
                  <td className="px-4 py-2"><Badge tone={r.status} className="whitespace-nowrap">{statusWord(r.status, r.mediaType, "title")}</Badge></td>
                  <td className="px-4 py-2 tabular-nums">{r.rating ?? ""}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-gray-500 dark:text-gray-400">{r.updatedAt.slice(0, 10)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length < total ? (
        <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-gray-600 dark:text-gray-400">
          {`Showing ${rows.length} of ${total}`}
          <Link to={showing(String(rows.length + PAGE))} replace preventScrollReset className={MORE}>Show more</Link>
          <Link to={showing("all")} replace preventScrollReset className={MORE}>Show all</Link>
        </p>
      ) : null}
      {rows.length === 0 ? <EmptyState icon={Search} message="No matches." className="mt-4" /> : null}
      <ElsewhereNote elsewhere={elsewhere} className="mt-4 text-center" />
    </div>
  );
}
