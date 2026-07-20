import { eq } from "drizzle-orm";
import { Form, Link, redirect, useLoaderData, useSearchParams } from "react-router";
import type { Route } from "./+types/_app._index";
import { getDb } from "../db/client.server";
import { series } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { nextUpWidget, recentWantToRead } from "../lib/dashboard.server";
import { setSeriesFollowStatus, suggestedFollows } from "../lib/follows.server";
import {
  lastReleaseCheckAt, latestNewReleases, maybeStartBackgroundReleaseCheck, newReleaseCount,
} from "../lib/releases.server";
import { searchLibrary } from "../lib/search.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  maybeStartBackgroundReleaseCheck(db, getProviders(db));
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
      nextUp: nextUpWidget(db),
      releases: { count: newReleaseCount(db), latest: latestNewReleases(db), lastCheckedAt: lastReleaseCheckAt(db) },
      suggestions: suggestedFollows(db),
      wantToRead: recentWantToRead(db),
    },
  };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const seriesId = Number(form.get("seriesId"));
  if (!Number.isInteger(seriesId)) throw new Response("bad series", { status: 400 });
  const db = getDb();
  const [s] = db.select().from(series).where(eq(series.id, seriesId)).all();
  if (!s) throw new Response("series not found", { status: 404 });
  if (intent === "follow") setSeriesFollowStatus(db, seriesId, "active");
  else if (intent === "dismiss") setSeriesFollowStatus(db, seriesId, "dropped");
  else throw new Response("bad intent", { status: 400 });
  return redirect("/");
}

function SortLink({ col, label }: { col: string; label: string }) {
  const [sp] = useSearchParams();
  const dir = sp.get("sort") === col && sp.get("dir") !== "desc" ? "desc" : "asc";
  const next = new URLSearchParams(sp);
  next.set("sort", col); next.set("dir", dir);
  return <Link to={`/?${next}`}>{label}</Link>;
}

export default function Library() {
  const { rows, widgets } = useLoaderData<typeof loader>();
  const [sp] = useSearchParams();
  return (
    <div>
      <Form method="get" action="/">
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
      {widgets.nextUp.length ? (
        <section>
          <h2>Next up</h2>
          <ul>
            {widgets.nextUp.map((n) => (
              <li key={n.workId}>
                <Link to={`/works/${n.workId}`}>{n.title}</Link> — <Link to={`/series/${n.seriesId}`}>{n.seriesName}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {widgets.releases.count > 0 ? (
        <section>
          <h2><Link to="/releases">New releases ({widgets.releases.count})</Link></h2>
          <ul>
            {widgets.releases.latest.map((r) => (
              <li key={r.id}>{r.title} — {r.seriesName}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {widgets.suggestions.length ? (
        <section>
          <h2>Suggested follows</h2>
          <ul>
            {widgets.suggestions.map((s) => (
              <li key={s.seriesId}>
                <Link to={`/series/${s.seriesId}`}>{s.name}</Link> ({s.readCount} read){" "}
                <Form method="post" style={{ display: "inline" }}>
                  <input type="hidden" name="seriesId" value={s.seriesId} />
                  <button name="intent" value="follow" type="submit">Follow</button>{" "}
                  <button name="intent" value="dismiss" type="submit">Dismiss</button>
                </Form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {widgets.wantToRead.length ? (
        <section>
          <h2><Link to="/?status=want_to_read">Want to read</Link></h2>
          <ul>
            {widgets.wantToRead.map((w) => (
              <li key={w.workId}><Link to={`/works/${w.workId}`}>{w.title}</Link></li>
            ))}
          </ul>
        </section>
      ) : null}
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
