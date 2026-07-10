import { Form, Link, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app._index";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { searchLibrary } from "../lib/search.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const sortParam = url.searchParams.get("sort");
  const dirParam = url.searchParams.get("dir");
  const sort = ["title", "author", "series", "updated"].includes(sortParam ?? "") ? (sortParam as "title" | "author" | "series" | "updated") : undefined;
  const dir = dirParam === "asc" || dirParam === "desc" ? dirParam : undefined;
  const rows = searchLibrary(getDb(), {
    q: url.searchParams.get("q") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
    mediaType: url.searchParams.get("type") ?? undefined,
    sort,
    dir,
  });
  return { rows };
}

function SortLink({ col, label }: { col: string; label: string }) {
  const [sp] = useSearchParams();
  const dir = sp.get("sort") === col && sp.get("dir") !== "desc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", dir);
  return <Link to={`/?${next}`}>{label}</Link>;
}

export default function Library() {
  const { rows } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <Form method="get">
        <input name="q" defaultValue={sp.get("q") ?? ""} placeholder="Search title, author, series, notes" />
        <select name="status" defaultValue={sp.get("status") ?? ""}>
          <option value="">any status</option>
          {["want_to_read", "in_progress", "read", "abandoned"].map((s) => <option key={s}>{s}</option>)}
        </select>
        <select name="type" defaultValue={sp.get("type") ?? ""}>
          <option value="">any type</option>
          {["book", "movie", "tv", "podcast"].map((t) => <option key={t}>{t}</option>)}
        </select>
        <button type="submit">Search</button>
      </Form>
      <table>
        <thead>
          <tr>
            <th><SortLink col="title" label="Title" /></th>
            <th><SortLink col="author" label="Creator" /></th>
            <th><SortLink col="series" label="Series" /></th>
            <th>Type</th><th>Status</th><th>Rating</th>
            <th><SortLink col="updated" label="Updated" /></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.workId}>
              <td><Link to={`/works/${r.workId}`}>{r.title}</Link></td>
              <td>{r.authors}</td>
              <td>{r.seriesId ? <Link to={`/series/${r.seriesId}`}>{r.seriesName}</Link> : "—"}</td>
              <td>{r.mediaType}</td><td>{r.status}</td><td>{r.rating ?? ""}</td>
              <td>{r.updatedAt.slice(0, 10)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? <p>No matches.</p> : null}
    </div>
  );
}
