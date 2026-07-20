import { useLoaderData } from "react-router";
import type { Route } from "./+types/_app";
import { AppShell } from "../components/AppShell";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { newReleaseCount } from "../lib/releases.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return { newReleases: newReleaseCount(getDb()) };
}

export default function AppLayout() {
  const { newReleases } = useLoaderData<typeof loader>();
  return <AppShell newReleases={newReleases} />;
}
