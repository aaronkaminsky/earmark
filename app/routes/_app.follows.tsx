import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.follows";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client.server";
import { follow } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { FOLLOW_STATUSES, listSeriesFollows, type FollowStatus } from "../lib/follows.server";
import { lastReleaseCheckAt, runReleaseCheck } from "../lib/releases.server";
import { getProviders } from "../providers/index.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return { rows: listSeriesFollows(db), lastCheckedAt: lastReleaseCheckAt(db) };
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
  if (intent !== "status") throw new Response("bad intent", { status: 400 });
  const followId = Number(form.get("followId"));
  const status = String(form.get("status"));
  if (!Number.isInteger(followId)) throw new Response("bad follow", { status: 400 });
  if (!(FOLLOW_STATUSES as readonly string[]).includes(status)) {
    throw new Response("bad status", { status: 400 });
  }
  db.update(follow).set({ status: status as FollowStatus, updatedAt: new Date().toISOString() })
    .where(eq(follow.id, followId)).run();
  return redirect("/follows");
}

export default function Follows() {
  const { rows, lastCheckedAt } = useLoaderData<typeof loader>();
  return (
    <div>
      <h1>Follows</h1>
      <Form method="post">
        <input type="hidden" name="intent" value="check" />
        <button type="submit">Check for new releases</button>{" "}
        <span>{lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}</span>
      </Form>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <Link to={`/series/${r.seriesId}`}>{r.seriesName}</Link>
            {r.lastCheckedAt ? ` · checked ${r.lastCheckedAt.slice(0, 10)}` : ""}{" "}
            <Form method="post" style={{ display: "inline" }}>
              <input type="hidden" name="intent" value="status" />
              <input type="hidden" name="followId" value={r.id} />
              <select name="status" defaultValue={r.status}>
                {["active", "paused", "dropped"].map((s) => <option key={s}>{s}</option>)}
              </select>{" "}
              <button type="submit">Update</button>
            </Form>
          </li>
        ))}
      </ul>
      {rows.length === 0 ? <p>No follows yet. Follow a series from its page.</p> : null}
    </div>
  );
}
