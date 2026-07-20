import { Link, Outlet, useLoaderData } from "react-router";
import type { Route } from "./+types/_app";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { newReleaseCount } from "../lib/releases.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return { newReleases: newReleaseCount(getDb()) };
}

export default function AppLayout() {
  const { newReleases } = useLoaderData<typeof loader>();
  return (
    <div>
      <nav>
        <Link to="/">Library</Link> <Link to="/series">Series</Link> <Link to="/add">Add</Link>{" "}
        <Link to="/import">Import</Link> <Link to="/follows">Follows</Link>{" "}
        <Link to="/releases">Releases{newReleases > 0 ? ` (${newReleases})` : ""}</Link>{" "}
        <a href="/export?format=json">Export</a>
      </nav>
      <Outlet />
    </div>
  );
}
