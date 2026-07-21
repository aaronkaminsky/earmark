import { Bell } from "lucide-react";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.releases";
import { eq } from "drizzle-orm";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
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
      <PageHeader
        title="Releases"
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Form method="post" className="flex items-center gap-2">
              <input type="hidden" name="intent" value="check" />
              <Button type="submit" variant="secondary">Check for new releases</Button>
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {lastCheckedAt ? `last checked ${lastCheckedAt.slice(0, 10)}` : "never checked"}
              </span>
            </Form>
            {rows.some((r) => r.state === "new") ? (
              <Form method="post">
                <input type="hidden" name="intent" value="seen_all" />
                <Button type="submit" variant="secondary">Mark all seen</Button>
              </Form>
            ) : null}
          </div>
        }
      />
      <ul className="space-y-2">
        {rows.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 text-sm shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_8px_-2px_rgba(0,0,0,0.06)] dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_4px_8px_-2px_rgba(0,0,0,0.4)]"
          >
            <span>
              <strong className="font-medium">{r.title}</strong>
              {" — "}
              <Link to={`/series/${r.seriesId}`} className="hover:text-orange-600 dark:hover:text-orange-400">{r.seriesName}</Link>
              {r.publicationDate ? ` (${r.publicationDate})` : ""}
              {" · "}{r.provider}{" · "}
              <Badge tone={r.state}>{r.state}</Badge>
            </span>
            {r.state === "new" || r.state === "seen" ? (
              <Form method="post" className="flex items-center gap-2">
                <input type="hidden" name="releaseId" value={r.id} />
                {r.state === "new" ? <Button name="intent" value="seen" type="submit" variant="secondary">Seen</Button> : null}
                <Button name="intent" value="add" type="submit">Add</Button>
                <Button name="intent" value="dismiss" type="submit" variant="secondary">Dismiss</Button>
              </Form>
            ) : null}
          </li>
        ))}
      </ul>
      {rows.length === 0 ? <EmptyState icon={Bell} message="No releases yet. Follow some series, then check." className="mt-4" /> : null}
    </div>
  );
}
