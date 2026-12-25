import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series_.new";
import { Button } from "../components/Button";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { setSeriesFollowStatus } from "../lib/follows.server";
import { isMediaType, MEDIA_TYPES, mediaTypeLabel } from "../lib/media";
import { addWorkToSeries, createSeries, worksMatchingSearch } from "../lib/series.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("New series");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const name = url.searchParams.get("name")?.trim() ?? "";
  const rawType = url.searchParams.get("mediaType") ?? "";
  const mediaType = isMediaType(rawType) ? rawType : "book";
  const author = url.searchParams.get("author")?.trim() ?? "";
  const works = worksMatchingSearch(getDb(), author, mediaType)
    .map((w, i) => ({ ...w, defaultPosition: i + 1 }));
  return { name, mediaType, author, works };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const form = await request.formData();

  const rawType = String(form.get("mediaType") ?? "book");
  if (!isMediaType(rawType)) throw new Response("bad media type", { status: 400 });
  const mediaType = rawType;

  const picked: { workId: number; position: number | null }[] = [];
  for (const raw of form.getAll("workId")) {
    const workId = Number(raw);
    if (!Number.isInteger(workId) || workId <= 0) throw new Response("bad work", { status: 400 });
    const rawPosition = form.get(`position_${workId}`);
    let position: number | null = null;
    if (rawPosition !== null && String(rawPosition).trim() !== "") {
      const n = Number(rawPosition);
      if (!Number.isFinite(n)) throw new Response("bad position", { status: 400 });
      position = n;
    }
    picked.push({ workId, position });
  }

  const name = String(form.get("name") ?? "").trim();
  if (!name) return { error: "Give the series a name.", existingSeriesId: null };
  const shouldFollow = form.get("follow") === "on";

  const db = getDb();
  const result = db.transaction(() => {
    const { seriesId, created } = createSeries(db, { name, mediaType });
    if (!created) return { seriesId, created: false };
    for (const { workId, position } of picked) addWorkToSeries(db, seriesId, workId, position);
    if (shouldFollow) setSeriesFollowStatus(db, seriesId, "active");
    return { seriesId, created: true };
  });

  if (!result.created) {
    return {
      error: `A series named "${name}" already exists. The picked books were not added.`,
      existingSeriesId: result.seriesId,
    };
  }
  return redirect(`/series/${result.seriesId}`);
}

export default function NewSeriesPage() {
  const { name, mediaType, author, works } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  return (
    <div>
      <PageHeader title="New series" />
      <Form method="post">
        <div className="mb-2 flex flex-wrap gap-2">
          <Input name="name" defaultValue={name} placeholder="Series name" className="min-w-48 flex-1" />
          <Select name="mediaType" defaultValue={mediaType} aria-label="Type">
            {MEDIA_TYPES.map((t) => <option key={t} value={t}>{mediaTypeLabel(t)}</option>)}
          </Select>
          <Input name="author" defaultValue={author} placeholder="Author or title" className="min-w-48 flex-1" aria-label="Search your library by author or title" />
          <Button type="submit" formMethod="get" formAction="/series/new" variant="secondary">Find books</Button>
        </div>
        <p className="mb-6 text-sm text-gray-500 dark:text-gray-400">
          Name the series, then search your library by author or title to find the books that belong in it.
          Positions are prefilled by publication year — edit them if the reading order differs.
        </p>

        {actionData?.error ? (
          <p className="mb-4 text-sm text-red-600 dark:text-red-400">
            {actionData.error}{" "}
            {actionData.existingSeriesId ? (
              <Link
                to={`/series/${actionData.existingSeriesId}`}
                className="underline hover:text-orange-600 dark:hover:text-orange-400"
              >
                Open it
              </Link>
            ) : null}
          </p>
        ) : null}

        <ul className="mb-4 space-y-2 text-sm">
          {works.map((w) => (
            <li
              key={w.id}
              className="flex items-center gap-3 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
            >
              <input
                type="checkbox" name="workId" value={w.id} defaultChecked
                aria-label={`Include ${w.title}`}
                className="h-4 w-4 accent-orange-600"
              />
              <span className="flex-1">
                {w.title}{w.authorName ? ` — ${w.authorName}` : ""}
                {w.firstPublicationYear ? ` (${w.firstPublicationYear})` : ""}
              </span>
              <Input
                name={`position_${w.id}`} type="number" step="any"
                defaultValue={w.defaultPosition} placeholder="#" className="w-16"
                aria-label={`Position of ${w.title}`}
              />
            </li>
          ))}
        </ul>
        <label className="mb-4 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
          <input type="checkbox" name="follow" defaultChecked className="h-4 w-4 accent-orange-600" />
          Follow this series (check for new releases)
        </label>
        <div>
          <Button type="submit">Create series</Button>
        </div>
      </Form>
    </div>
  );
}
