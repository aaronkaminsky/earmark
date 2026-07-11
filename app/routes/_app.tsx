import { Link, Outlet } from "react-router";
import type { Route } from "./+types/_app";
import { requireAuth } from "../lib/auth.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return null;
}

export default function AppLayout() {
  return (
    <div>
      <nav>
        <Link to="/">Library</Link> <Link to="/add">Add</Link>{" "}
        <Link to="/import">Import</Link> <a href="/export?format=json">Export</a>
      </nav>
      <Outlet />
    </div>
  );
}
