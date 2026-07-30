import { Form, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.series_.new";
import { Button } from "../components/Button";
import { Input } from "../components/Input";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { worksByAuthorSearch } from "../lib/series.server";

const MEDIA_TYPES = ["book", "movie", "tv", "podcast"] as const;
type MediaType = (typeof MEDIA_TYPES)[number];

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  const name = url.searchParams.get("name")?.trim() ?? "";
  const rawType = url.searchParams.get("mediaType") ?? "";
  const mediaType: MediaType = MEDIA_TYPES.includes(rawType as MediaType)
    ? (rawType as MediaType) : "book";
  const author = url.searchParams.get("author")?.trim() ?? "";
  const works = worksByAuthorSearch(getDb(), author, mediaType)
    .map((w, i) => ({ ...w, defaultPosition: i + 1 }));
  return { name, mediaType, author, works };
}

export default function NewSeriesPage() {
  const { name, mediaType, author, works } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader title="New series" />
      <Form method="get" action="/series/new" className="mb-6 flex flex-wrap gap-2">
        <Input name="name" defaultValue={name} placeholder="Series name" className="min-w-48 flex-1" />
        <Select name="mediaType" defaultValue={mediaType}>
          {MEDIA_TYPES.map((t) => <option key={t}>{t}</option>)}
        </Select>
        <Input name="author" defaultValue={author} placeholder="Author" className="min-w-48 flex-1" />
        <Button type="submit">Find books</Button>
      </Form>
      <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
        Name the series, then search your library by author to find the books that belong in it.
      </p>
      <ul className="space-y-2 text-sm">
        {works.map((w) => (
          <li
            key={w.id}
            className="flex items-center gap-3 rounded-xl bg-white p-3 shadow-raised dark:bg-gray-900 dark:shadow-raised-dark"
          >
            <span className="w-8 tabular-nums text-gray-500 dark:text-gray-400">{w.defaultPosition}</span>
            <span className="flex-1">
              {w.title} — {w.authorName}
              {w.firstPublicationYear ? ` (${w.firstPublicationYear})` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
