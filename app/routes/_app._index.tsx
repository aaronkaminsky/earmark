import { redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app._index";
import { BackupNotice } from "../components/BackupNotice";
import { PageHeader } from "../components/PageHeader";
import { ReleaseCheckNotice } from "../components/ReleaseCheck";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { backupHealth } from "../lib/backup.server";
import { maybeStartBackgroundReleaseCheck, releaseCheckState } from "../lib/releases.server";
import { getProviders, getSeriesSource } from "../providers/index.server";

/** The library page's own query params. Any of them on `/` is an old library link. */
export const LIBRARY_QUERY_PARAMS = ["q", "status", "type", "sort", "dir", "removed"] as const;

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const url = new URL(request.url);
  if (LIBRARY_QUERY_PARAMS.some((p) => url.searchParams.has(p))) throw redirect(`/library${url.search}`);
  const db = getDb();
  maybeStartBackgroundReleaseCheck(db, getProviders(db), getSeriesSource(db));
  return { backup: backupHealth(db), releaseCheck: releaseCheckState(db) };
}

export default function Now() {
  const { backup, releaseCheck } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader title="Now" />
      <BackupNotice health={backup} />
      <ReleaseCheckNotice state={releaseCheck} />
    </div>
  );
}
