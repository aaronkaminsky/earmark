import { useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import_.netflix";
import { HistoryReview } from "../components/HistoryReview";
import { requireAuth } from "../lib/auth.server";
import { historyAction, historyData } from "../lib/history-route.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("Netflix history");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return historyData("netflix", request);
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  return historyAction("netflix", request);
}

export default function NetflixReview() {
  return <HistoryReview service="netflix" page={useLoaderData<typeof loader>()} />;
}
