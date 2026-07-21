import { and, eq, ne } from "drizzle-orm";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series_.$id";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { CoverThumb } from "../components/CoverThumb";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { series } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { FOLLOW_STATUSES, getSeriesFollow, setSeriesFollowStatus, type FollowStatus } from "../lib/follows.server";
import { mergeSeries, pendingUndoForTarget, seriesProgress, undoLastMerge } from "../lib/series.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const otherSeries = db.select({ id: series.id, name: series.name }).from(series)
    .where(ne(series.id, Number(params.id))).all();
  return {
    ...seriesProgress(db, Number(params.id)),
    otherSeries,
    follow: getSeriesFollow(db, Number(params.id)),
    pendingUndo: pendingUndoForTarget(db, Number(params.id)),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "follow") {
    const status = String(form.get("status"));
    if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
      throw new Response("bad status", { status: 400 });
    }
    const seriesId = Number(params.id);
    const [s] = getDb().select().from(series).where(eq(series.id, seriesId)).all();
    if (!s) throw new Response("series not found", { status: 404 });
    setSeriesFollowStatus(getDb(), seriesId, status as FollowStatus);
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "rename") {
    const name = String(form.get("name") ?? "").trim();
    if (!name) throw new Response("bad name", { status: 400 });
    const seriesId = Number(params.id);
    const db = getDb();
    const [current] = db.select().from(series).where(eq(series.id, seriesId)).all();
    if (!current) throw new Response("series not found", { status: 404 });
    const [collision] = db.select().from(series)
      .where(and(eq(series.name, name), eq(series.mediaType, current.mediaType), ne(series.id, seriesId))).all();
    if (collision) {
      throw new Response("name already used by another series of this type — use merge instead", { status: 400 });
    }
    db.update(series).set({ name }).where(eq(series.id, seriesId)).run();
    return redirect(`/series/${seriesId}`);
  }
  if (intent === "undo_merge") {
    const seriesId = Number(params.id);
    const db = getDb();
    if (!pendingUndoForTarget(db, seriesId)) throw new Response("nothing to undo", { status: 400 });
    const newSourceId = undoLastMerge(db);
    return redirect(`/series/${newSourceId}`);
  }
  if (intent !== "merge") throw new Response("bad intent", { status: 400 });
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
      <PageHeader title={p.seriesName} />
      <Card className="mb-6 space-y-1 text-sm">
        <p><strong className="font-semibold">Last read:</strong> {last ? last.title : "none"}</p>
        <p><strong className="font-semibold">Next up:</strong> {next ? next.title : "caught up (or nothing tracked)"}</p>
      </Card>

      <div className="mb-6 flex flex-wrap gap-3">
        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="follow" />
          {p.follow && p.follow.status !== "dropped" ? (
            <>
              <Select name="status" defaultValue={p.follow.status}>
                {["active", "paused", "dropped"].map((s) => <option key={s}>{s}</option>)}
              </Select>
              <Button type="submit" variant="secondary">Update follow</Button>
            </>
          ) : (
            <>
              <input type="hidden" name="status" value="active" />
              <Button type="submit">Follow</Button>
            </>
          )}
        </Form>

        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="rename" />
          <Input name="name" defaultValue={p.seriesName} />
          <Button type="submit" variant="secondary">Rename</Button>
        </Form>

        {p.pendingUndo ? (
          <Form method="post">
            <input type="hidden" name="intent" value="undo_merge" />
            <Button type="submit" variant="secondary">Undo merge of {p.pendingUndo}</Button>
          </Form>
        ) : null}
      </div>

      <ol className="mb-6 space-y-2">
        {p.works.map((w) => (
          <li key={w.workId} value={w.position ?? undefined} className="flex items-center gap-3">
            <CoverThumb coverUrl={w.coverUrl} mediaType={p.mediaType} />
            <div>
              <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
              {" — "}
              {w.status ? <Badge tone={w.status}>{w.status}</Badge> : <span className="text-gray-500 dark:text-gray-400">not in library</span>}
            </div>
          </li>
        ))}
      </ol>

      {p.otherSeries.length ? (
        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="merge" />
          <Select name="targetId">
            {p.otherSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Button type="submit" variant="secondary">Merge this series into selected</Button>
        </Form>
      ) : null}
    </div>
  );
}
