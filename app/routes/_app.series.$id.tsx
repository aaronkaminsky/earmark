import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series.$id";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { seriesProgress } from "../lib/series.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  return seriesProgress(getDb(), Number(params.id));
}

export default function SeriesPage() {
  const p = useLoaderData<typeof loader>();
  const last = p.works.find((w) => w.workId === p.lastReadWorkId);
  const next = p.works.find((w) => w.workId === p.nextUnreadWorkId);
  return (
    <div>
      <h1>{p.seriesName}</h1>
      <p>
        <strong>Last read:</strong> {last ? last.title : "none"} ·{" "}
        <strong>Next up:</strong> {next ? next.title : "caught up (or nothing tracked)"}
      </p>
      <ol>
        {p.works.map((w) => (
          <li key={w.workId} value={w.position ?? undefined}>
            <Link to={`/works/${w.workId}`}>{w.title}</Link> — {w.status ?? "not in library"}
          </li>
        ))}
      </ol>
    </div>
  );
}
