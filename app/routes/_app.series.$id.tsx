import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series.$id";
import { ne } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { series } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { mergeSeries, seriesProgress } from "../lib/series.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const otherSeries = db.select({ id: series.id, name: series.name }).from(series)
    .where(ne(series.id, Number(params.id))).all();
  return { ...seriesProgress(db, Number(params.id)), otherSeries };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  if (String(form.get("intent")) !== "merge") throw new Response("bad intent", { status: 400 });
  const rawTargetId = form.get("targetId");
  if (rawTargetId === null || rawTargetId === "") {
    throw new Response("bad target", { status: 400 });
  }
  const targetId = Number(rawTargetId);
  if (!Number.isInteger(targetId)) throw new Response("bad target", { status: 400 });
  try {
    mergeSeries(getDb(), targetId, Number(params.id));
  } catch {
    throw new Response("series not found", { status: 404 });
  }
  return redirect(`/series/${targetId}`);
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
      {p.otherSeries.length ? (
        <Form method="post">
          <input type="hidden" name="intent" value="merge" />
          <select name="targetId">
            {p.otherSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>{" "}
          <button type="submit">Merge this series into selected</button>
        </Form>
      ) : null}
    </div>
  );
}
