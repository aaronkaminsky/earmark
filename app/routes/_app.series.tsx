import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app.series";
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
  const dir = sp.get("sort") === col && sp.get("dir") !== "desc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", dir);
  return <Link to={`/series?${next}`}>{label}</Link>;
}

export default function SeriesList() {
  const { rows } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <h1>Series</h1>
      <Form method="get">
        <input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search series" />
        <button type="submit">Search</button>
      </Form>
      <table>
        <thead>
          <tr>
            <th><SortLink col="name" label="Name" /></th>
            <th><SortLink col="mediaType" label="Type" /></th>
            <th><SortLink col="workCount" label="Works" /></th>
            <th>Follow status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><Link to={`/series/${r.id}`}>{r.name}</Link></td>
              <td>{r.mediaType}</td>
              <td>{r.workCount}</td>
              <td>{r.followStatus ?? "not followed"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? <p>No series found.</p> : null}
    </div>
  );
}
