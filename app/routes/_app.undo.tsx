import { Undo2 } from "lucide-react";
import { data, Form, Link, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import type { Route } from "./+types/_app.undo";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { ActionError } from "../lib/action-error";
import { minutesAgo } from "../lib/ago";
import { requireAuth } from "../lib/auth.server";
import { pageTitle } from "../lib/page-title";
import { publishNotice } from "../lib/save-notice";
import { undo, undoable } from "../lib/undo.server";

export const meta = () => pageTitle("Undo");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const now = Date.now();
  return { items: undoable(getDb(), now).map(({ at, ...u }) => ({ ...u, when: minutesAgo(now - Date.parse(at)) })) };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const id = Number((await request.formData()).get("id"));
  if (!Number.isInteger(id) || id <= 0) return data({ error: "Nothing to undo." }, { status: 400 });
  try {
    const { label, path } = undo(getDb(), id);
    return { undone: label, path };
  } catch (e) {
    if (e instanceof ActionError) return data({ error: e.message }, { status: e.status });
    throw e;
  }
}

/** Opens what came back, and says so there. With `stay`, the list it was cleared from just shows it again. */
export async function clientAction({ request, serverAction }: Route.ClientActionArgs) {
  const stay = (await request.clone().formData()).has("stay");
  const result = await serverAction();
  if (stay || !("undone" in result)) return result;
  publishNotice({ workId: "", text: `Undone: ${result.undone}` });
  return redirect(result.path);
}

export default function UndoPage() {
  const { items } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  return (
    <div>
      <PageHeader title="Undo" />
      <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">What you removed, merged or cleared from a list in the last hour. Anything you changed since then stays.</p>
      {result && "error" in result ? (
        <p role="alert" className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{result.error}</p>
      ) : null}
      {/* Without JavaScript the answer comes back here. */}
      {result && "undone" in result ? <p role="status" className="mb-4 text-sm">Undone: {result.undone}. <Link to={result.path} className="underline">Open it</Link></p> : null}
      {items.length ? (
        <Card>
          <ul className="divide-y divide-gray-200 dark:divide-gray-800">
            {items.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="font-medium break-words">{u.label}</p>
                  <p className="text-sm text-gray-500 dark:text-gray-400">{u.when}{u.blockedBy ? ` · Undo this first: ${u.blockedBy}` : ""}</p>
                </div>
                {u.blockedBy ? null : (
                  <Form method="post">
                    <input type="hidden" name="id" value={u.id} />
                    <Button type="submit" variant="secondary" disabled={busy} aria-label={`Undo: ${u.label}`}>Undo</Button>
                  </Form>
                )}
              </li>
            ))}
          </ul>
        </Card>
      ) : <EmptyState icon={Undo2} message="Nothing to undo." />}
    </div>
  );
}
