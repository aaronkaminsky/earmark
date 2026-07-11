import { Form, Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.works.$id";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { consumptionEvent, creator, edition, libraryEntry, series, seriesWork, work, workCreator } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { upsertLibraryEntry } from "../lib/catalog.server";

const STATUSES = ["want_to_read", "in_progress", "read", "abandoned"] as const;

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  const id = Number(params.id);
  const [w] = db.select().from(work).where(eq(work.id, id)).all();
  if (!w) throw new Response("not found", { status: 404 });
  const creators = db.select({ name: creator.name }).from(workCreator)
    .innerJoin(creator, eq(creator.id, workCreator.creatorId)).where(eq(workCreator.workId, id)).all();
  const seriesRows = db.select({ id: series.id, name: series.name, position: seriesWork.position })
    .from(seriesWork).innerJoin(series, eq(series.id, seriesWork.seriesId))
    .where(eq(seriesWork.workId, id)).all();
  const editions = db.select().from(edition).where(eq(edition.workId, id)).all();
  const [entry] = db.select().from(libraryEntry).where(eq(libraryEntry.workId, id)).all();
  const events = db.select().from(consumptionEvent).where(eq(consumptionEvent.workId, id)).all();
  return { w, creators, seriesRows, editions, entry: entry ?? null, events };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();
  const rawStatus = String(form.get("status"));
  if (!STATUSES.includes(rawStatus as (typeof STATUSES)[number])) {
    throw new Response("bad status", { status: 400 });
  }
  const status = rawStatus as (typeof STATUSES)[number];
  const rawRating = form.get("rating");
  let rating: number | null = null;
  if (rawRating !== null && rawRating !== "") {
    const n = Number(rawRating);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw new Response("bad rating", { status: 400 });
    rating = n;
  }
  upsertLibraryEntry(getDb(), Number(params.id), {
    status,
    rating,
    notes: String(form.get("notes") ?? "") || null,
    statusOverridden: true,
  });
  return null;
}

export default function WorkPage() {
  const { w, creators, seriesRows, editions, entry, events } = useLoaderData<typeof loader>();
  return (
    <div>
      <h1>{w.title}</h1>
      <p>{creators.map((c) => c.name).join(", ")} · {w.mediaType}
        {w.firstPublicationYear ? ` · ${w.firstPublicationYear}` : ""}</p>
      {seriesRows.map((s) => (
        <p key={s.id}><Link to={`/series/${s.id}`}>{s.name}</Link>{s.position ? ` #${s.position}` : ""}</p>
      ))}
      <Form method="post">
        <select name="status" defaultValue={entry?.status ?? "read"}>
          {["want_to_read", "in_progress", "read", "abandoned"].map((s) => <option key={s}>{s}</option>)}
        </select>
        <input name="rating" type="number" min={1} max={5} defaultValue={entry?.rating ?? ""} placeholder="rating" />
        <textarea name="notes" defaultValue={entry?.notes ?? ""} placeholder="notes" />
        <button type="submit">Save</button>
      </Form>
      <h2>Editions</h2>
      <ul>{editions.map((e) => <li key={e.id}>{e.format} {e.isbn13 ?? e.isbn10 ?? ""}</li>)}</ul>
      <h2>History</h2>
      <ul>{events.map((e) => <li key={e.id}>{e.source} · {e.occurredAt ?? e.createdAt}</li>)}</ul>
    </div>
  );
}
