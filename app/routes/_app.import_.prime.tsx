import { useLoaderData } from "react-router";
import type { Route } from "./+types/_app.import_.prime";
import { HistoryReview } from "../components/HistoryReview";
import { requireAuth } from "../lib/auth.server";
import { historyAction, historyData } from "../lib/history-route.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("Prime Video history");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  return historyData("prime", request);
}

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  return historyAction("prime", request);
}

export default function PrimeReview() {
  return <HistoryReview service="prime" page={useLoaderData<typeof loader>()} />;
}
