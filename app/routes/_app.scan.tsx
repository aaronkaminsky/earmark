import type { Route } from "./+types/_app.scan";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { anthropicApiKey, defaultVisionModel, fixtureVision } from "../lib/config.server";
import { totalVisionSpend } from "../lib/scan.server";
import { PRICES, VISION_MODELS, type VisionModel } from "../lib/vision-pricing";

const MODEL_LABELS: Record<VisionModel, string> = {
  "claude-opus-5": "Opus 5",
  "claude-sonnet-5": "Sonnet 5",
  "claude-haiku-4-5": "Haiku 4.5",
};

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return {
    // Fixture mode calls no API, so it needs no key — that is what lets the e2e run.
    configured: anthropicApiKey() !== undefined || fixtureVision(),
    defaultModel: defaultVisionModel(),
    models: VISION_MODELS.map((id) => ({ id, label: MODEL_LABELS[id], prices: PRICES[id] })),
    spend: totalVisionSpend(db),
  };
}

export default function ScanPage() {
  return <PageHeader title="Scan" />;
}
