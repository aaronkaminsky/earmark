import { Users } from "lucide-react";
import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.creators";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { ElsewhereNote } from "../components/SideSwitch";
import { SortLink } from "../components/SortLink";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { viewOf } from "../lib/side.server";
import { listAllCreators } from "../lib/creators.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("Creators");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const sort = ["name", "workCount"].includes(sortParam ?? "")
    ? (sortParam as "name" | "workCount") : undefined;
  const dir = url.searchParams.get("dir") === "desc" ? "desc" : "asc";
  const works = url.searchParams.get("works") === "none" ? "none" : undefined;
  const followParam = url.searchParams.get("follow");
  const follow = followParam === "active" || followParam === "archived" ? followParam : undefined;
  const db = getDb();
  const list = listAllCreators(db, { q: url.searchParams.get("q") ?? undefined, works, sort, dir, follow });
  return (await viewOf(db, request)).pick(list, (r, has) => has("creator", r.id));
}

export default function CreatorsList() {
  const { rows, elsewhere } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <PageHeader title="Creators" />
      <Form method="get" action="/creators" className="mb-6 flex flex-wrap gap-2">
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search creators" aria-label="Search creators" className="min-w-48 flex-1" />
        <Select name="works" defaultValue={sp.get("works") ?? ""} aria-label="Filter by works">
          <option value="">any</option>
          <option value="none">no works</option>
        </Select>
        <Select name="follow" defaultValue={sp.get("follow") ?? ""} aria-label="Filter by follow status">
          <option value="">any follow status</option>
          <option value="active">followed</option>
          <option value="archived">archived follows</option>
        </Select>
        <Button type="submit">Search</Button>
      </Form>
      <div className="overflow-x-auto rounded-xl bg-white shadow-card dark:bg-gray-900 dark:shadow-card-dark">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <th className="px-4 py-3"><SortLink col="name" label="Name" basePath="/creators" /></th>
              <th className="px-4 py-3"><SortLink col="workCount" label="Works" basePath="/creators" /></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                <td className="px-4 py-2">
                  <Link to={`/creators/${r.id}`} title={r.name} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.name}</Link>
                </td>
                <td className="px-4 py-2 tabular-nums">{r.workCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? <EmptyState icon={Users} message="No creators found." className="mt-4" /> : null}
      <ElsewhereNote elsewhere={elsewhere} className="mt-4 text-center" />
    </div>
  );
}
