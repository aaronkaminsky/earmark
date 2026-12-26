import { useLoaderData } from "react-router";
import type { Route } from "./+types/_app";
import { AppShell } from "../components/AppShell";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { maybeStartDetailsFill } from "../lib/book-details.server";
import { getProviders, getScreenSource, getSeriesSource } from "../providers/index.server";
import { maybeStartScreenRefresh } from "../lib/screen.server";
import { tidyCount } from "../lib/tidy.server";
import { undoSummary } from "../lib/undo.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  // Every way of adding a book ends on a page, so this catches them all without slowing the add.
  maybeStartDetailsFill(db, { providers: getProviders(db), seriesSource: getSeriesSource(db) });
  maybeStartScreenRefresh(db, getScreenSource(db));
  return { tidyCount: tidyCount(db), undo: undoSummary(db) };
}

export default function AppLayout() {
  const { tidyCount, undo } = useLoaderData<typeof loader>();
  return <AppShell tidyCount={tidyCount} undo={undo} />;
}
