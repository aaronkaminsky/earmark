import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.creators_.$id";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { creatorDetail, deleteCreator, renameCreator } from "../lib/creators.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAuth(request);
  const detail = creatorDetail(getDb(), Number(params.id));
  if (!detail) throw new Response("creator not found", { status: 404 });
  return { creator: detail };
}

export async function action({ request, params }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const id = Number(params.id);

  if (intent === "rename") {
    try {
      renameCreator(db, id, String(form.get("name") ?? ""));
    } catch (e) {
      const message = e instanceof Error ? e.message : "rename failed";
      throw new Response(message, { status: message === "creator not found" ? 404 : 400 });
    }
    return redirect(`/creators/${id}`);
  }

  if (intent === "delete_creator") {
    try {
      deleteCreator(db, id);
    } catch (e) {
      const message = e instanceof Error ? e.message : "delete failed";
      throw new Response(message, { status: message === "creator not found" ? 404 : 400 });
    }
    return redirect("/creators");
  }

  throw new Response("bad intent", { status: 400 });
}

export default function CreatorPage() {
  const { creator } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader title={creator.name} />

      <div className="mb-6 flex flex-wrap gap-3">
        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="intent" value="rename" />
          <Input name="name" defaultValue={creator.name} aria-label="Creator name" />
          <Button type="submit" variant="secondary">Rename</Button>
        </Form>

        {creator.works.length === 0 ? (
          <Form
            method="post"
            onSubmit={(e) => { if (!confirm(`Delete "${creator.name}"?`)) e.preventDefault(); }}
          >
            <input type="hidden" name="intent" value="delete_creator" />
            <Button type="submit" variant="secondary">Delete creator</Button>
          </Form>
        ) : null}
      </div>

      <Card>
        <h2 className="mb-2 text-sm font-semibold text-gray-500 dark:text-gray-400">
          Works ({new Set(creator.works.map((w) => w.workId)).size})
        </h2>
        {creator.works.length ? (
          <ul className="space-y-1.5 text-sm">
            {creator.works.map((w) => (
              <li key={`${w.workId}-${w.role}`}>
                <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
                {w.seriesNames ? <span className="text-gray-500 dark:text-gray-400"> · {w.seriesNames}</span> : null}
                {w.role !== "author" ? <span className="text-gray-500 dark:text-gray-400"> · {w.role}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            No works. This creator can be deleted.
          </p>
        )}
      </Card>
    </div>
  );
}
