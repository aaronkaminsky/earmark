import { useLoaderData } from "react-router";
import type { Route } from "./+types/_app";
import { AppShell } from "../components/AppShell";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { tidyCount } from "../lib/tidy.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return { tidyCount: tidyCount(getDb()) };
}

export default function AppLayout() {
  const { tidyCount } = useLoaderData<typeof loader>();
  return <AppShell tidyCount={tidyCount} />;
}
