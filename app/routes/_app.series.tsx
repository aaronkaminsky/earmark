import { ChevronDown, ChevronUp, Layers } from "lucide-react";
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.series";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { mediaTypeIcon } from "../components/icons";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { listAllSeries } from "../lib/series.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const sort = ["name", "mediaType", "workCount"].includes(sortParam ?? "")
    ? (sortParam as "name" | "mediaType" | "workCount") : undefined;
  const dir = url.searchParams.get("dir") === "desc" ? "desc" : "asc";
  const rows = listAllSeries(getDb(), { q: url.searchParams.get("q") ?? undefined, sort, dir });
  return { rows };
}

function SortLink({ col, label }: { col: string; label: string }) {
  const [sp] = useSearchParams();
  const isActive = sp.get("sort") === col;
  const currentDir = sp.get("dir") !== "desc" ? "asc" : "desc";
  const nextDir = isActive && currentDir === "asc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", nextDir);
  return (
    <Link to={`/series?${next}`} className="inline-flex items-center gap-1 hover:text-orange-600 dark:hover:text-orange-400">
      {label}
      {isActive && currentDir === "asc" ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : null}
      {isActive && currentDir === "desc" ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : null}
    </Link>
  );
}

export default function SeriesList() {
  const { rows } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <PageHeader title="Series" />
      <Form method="get" action="/series" className="mb-6 flex gap-2">
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search series" className="min-w-48 flex-1" />
        <Button type="submit">Search</Button>
      </Form>
      <div className="overflow-x-auto rounded-xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_16px_-4px_rgba(0,0,0,0.08)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_8px_16px_-4px_rgba(0,0,0,0.4)]">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3"><SortLink col="name" label="Name" /></th>
              <th className="px-4 py-3"><SortLink col="mediaType" label="Type" /></th>
              <th className="px-4 py-3"><SortLink col="workCount" label="Works" /></th>
              <th className="px-4 py-3">Follow status</th>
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
