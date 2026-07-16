import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.releases";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { release } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import {
  addReleaseToLibrary, lastReleaseCheckAt, listReleases, runReleaseCheck,
} from "../lib/releases.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return { rows: listReleases(db), lastCheckedAt: lastReleaseCheckAt(db) };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "check") {
    await runReleaseCheck(db, getProviders(db));
    return redirect("/releases");
  }
  if (intent === "seen_all") {
    db.update(release).set({ state: "seen", updatedAt: new Date().toISOString() })
      .where(eq(release.state, "new")).run();
    return redirect("/releases");
  }
  const releaseId = Number(form.get("releaseId"));
  if (!Number.isInteger(releaseId)) throw new Response("bad release", { status: 400 });
  if (intent === "seen" || intent === "dismiss") {
    const state = intent === "seen" ? "seen" : "dismissed";
    db.update(release).set({ state, updatedAt: new Date().toISOString() })
      .where(eq(release.id, releaseId)).run();
    return redirect("/releases");
  }
  if (intent === "add") {
    try {
      addReleaseToLibrary(db, releaseId);
    } catch {
      throw new Response("release not found", { status: 404 });
    }
    return redirect("/releases");
  }
  throw new Response("bad intent", { status: 400 });
}

export default function Releases() {
  const { rows, lastCheckedAt } = useLoaderData<typeof loader>();
  return (
    <div>
      <h1>Releases</h1>
      <Form method="post">
        <input type="hidden" name="intent" value="check" />
        <button type="submit">Check for new releases</button>{" "}
        <span>{lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}</span>
      </Form>
      {rows.some((r) => r.state === "new") ? (
        <Form method="post">
          <input type="hidden" name="intent" value="seen_all" />
          <button type="submit">Mark all seen</button>
        </Form>
      ) : null}
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <strong>{r.title}</strong> — <Link to={`/series/${r.seriesId}`}>{r.seriesName}</Link>
            {r.publicationDate ? ` (${r.publicationDate})` : ""} · {r.provider} · {r.state}
            {r.state === "new" || r.state === "seen" ? (
              <Form method="post" style={{ display: "inline" }}>
                <input type="hidden" name="releaseId" value={r.id} />
                {r.state === "new" ? <button name="intent" value="seen" type="submit">Seen</button> : null}{" "}
                <button name="intent" value="add" type="submit">Add</button>{" "}
                <button name="intent" value="dismiss" type="submit">Dismiss</button>
              </Form>
            ) : null}
          </li>
        ))}
      </ul>
      {rows.length === 0 ? <p>No releases yet. Follow some series, then check.</p> : null}
    </div>
  );
}
