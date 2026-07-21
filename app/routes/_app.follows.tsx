import { Star } from "lucide-react";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.follows";
import { eq } from "drizzle-orm";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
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
      <PageHeader
        title="Follows"
        action={
          <Form method="post" className="flex items-center gap-2">
            <input type="hidden" name="intent" value="check" />
            <Button type="submit" variant="secondary">Check for new releases</Button>
            <span className="text-xs text-gray-500 dark:text-gray-400">
              {lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}
            </span>
          </Form>
        }
      />
      <ul className="space-y-2">
        {rows.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 text-sm shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_8px_-2px_rgba(0,0,0,0.06)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_4px_8px_-2px_rgba(0,0,0,0.4)]"
          >
            <span>
              <Link to={`/series/${r.seriesId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{r.seriesName}</Link>
              {r.lastCheckedAt ? <span className="ml-2 text-gray-500 dark:text-gray-400">checked {r.lastCheckedAt.slice(0, 10)}</span> : null}
            </span>
            <Form method="post" className="flex items-center gap-2">
              <input type="hidden" name="intent" value="status" />
              <input type="hidden" name="followId" value={r.id} />
              <Select name="status" defaultValue={r.status}>
                {["active", "paused", "dropped"].map((s) => <option key={s}>{s}</option>)}
              </Select>
              <Button type="submit" variant="secondary">Update</Button>
            </Form>
          </li>
        ))}
      </ul>
      {rows.length === 0 ? <EmptyState icon={Star} message="No follows yet. Follow a series from its page." className="mt-4" /> : null}
    </div>
  );
}
