import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.releases";
import { ElsewhereNote } from "../components/SideSwitch";
import { PageHeader } from "../components/PageHeader";
import { ReleaseCheckControl } from "../components/ReleaseCheck";
import { ReleasesInbox } from "../components/ReleasesInbox";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { viewOf } from "../lib/side.server";
import { handleReleaseAction } from "../lib/release-actions.server";
import { isReleasePlotsRunning, maybeStartReleasePlots } from "../lib/release-plots.server";
import { inboxGroups, recentlySettled, releaseCheckState } from "../lib/releases.server";
import { getProviders, getSeriesSource } from "../providers/index.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("Releases");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  maybeStartReleasePlots(db, { providers: getProviders(db), seriesSource: getSeriesSource(db) });
  const showAll = new URL(request.url).searchParams.get("lang") === "all";
  const view = await viewOf(db, request);
  const { rows: groups, elsewhere } = view.pick(inboxGroups(db, { showAll }).groups, (g, has) => has(g.targetType, g.targetId));
  return { groups, elsewhere, hiddenCount: inboxGroups(db, { showAll, isOn: (r) => view.has(r.targetType, r.targetId) }).hiddenCount, showAll, checkState: releaseCheckState(db), looking: isReleasePlotsRunning(), books: recentlySettled(db) };
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();
  const lang = new URL(request.url).searchParams.get("lang");
  const redirectTarget = lang === "all" ? "/releases?lang=all" : "/releases";
  const response = handleReleaseAction(db, form, redirectTarget);
  if (!response) throw new Response("bad intent", { status: 400 });
  return response;
}

export default function Releases() {
  const { groups, elsewhere, hiddenCount, showAll, checkState, looking, books } = useLoaderData<typeof loader>();
  return (
    <div>
      <PageHeader
        title="Releases"
        action={<ReleaseCheckControl state={checkState} />}
      />
      {hiddenCount > 0 ? (
        <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
          {showAll ? (
            <>
              Showing {hiddenCount} non-English {hiddenCount === 1 ? "release" : "releases"}.{" "}
              <Link to="/releases" className="font-medium text-orange-600 hover:underline dark:text-orange-400">Hide</Link>
            </>
          ) : (
            <>
              {hiddenCount} non-English {hiddenCount === 1 ? "release" : "releases"} hidden.{" "}
              <Link to="/releases?lang=all" className="font-medium text-orange-600 hover:underline dark:text-orange-400">Show all</Link>
            </>
          )}
        </p>
      ) : null}
      <ReleasesInbox groups={groups} looking={looking} books={books} />
      <ElsewhereNote elsewhere={elsewhere} className="mt-4 text-center" />
    </div>
  );
}
