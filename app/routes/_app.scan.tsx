import { redirect } from "react-router";
import type { Route } from "./+types/_app.scan";
import { PageHeader } from "../components/PageHeader";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { anthropicApiKey, defaultVisionModel, fixtureVision } from "../lib/config.server";
import { processBatch } from "../lib/import.server";
import { isLibraryStatus } from "../lib/library-status";
import { createBatchFromPhoto, recordVisionUsage, totalVisionSpend } from "../lib/scan.server";
import { PRICES, VISION_MODELS, isVisionModel, type VisionModel } from "../lib/vision-pricing";
import { getProviders } from "../providers/index.server";
import { extractBooks, VisionError, type ImageMediaType, type VisionErrorKind } from "../providers/vision.server";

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

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

const MEDIA_TYPES: readonly ImageMediaType[] = [
  "image/jpeg", "image/png", "image/gif", "image/webp",
];

function isMediaType(v: string): v is ImageMediaType {
  return (MEDIA_TYPES as readonly string[]).includes(v);
}

/**
 * One message per kind, exhaustively — the Record makes a new VisionErrorKind a
 * type error rather than a silently generic message. `not_configured` normally
 * never reaches here (the loader renders that state instead) but is covered
 * anyway, since a key can be removed between page load and submit.
 */
const ERROR_COPY: Record<VisionErrorKind, string> = {
  not_configured:
    "ANTHROPIC_API_KEY is not set. See the README for how to configure scanning.",
  key_rejected:
    "The Anthropic API key was rejected. Check it hasn't been revoked or rotated.",
  billing:
    "Anthropic billing needs attention — check your account at console.anthropic.com.",
  rate_limited: "Too many scans just now. Wait a moment and try again.",
  overloaded: "Anthropic is busy right now. This one is worth retrying.",
  unreachable: "Could not reach the Anthropic API. Check this machine's connectivity.",
  refused: "The model declined to read this photograph. Try a different photo.",
  truncated:
    "That was too much shelf for one photo. Photograph a narrower section and try again.",
  bad_response: "The API returned something unreadable. Try that scan again.",
};

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);

  // Cheap guard first: refuse an oversized body before buffering it into memory.
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD_BYTES) {
    return { error: "That photo is too large — 8 MB is the limit after resizing." };
  }

  const form = await request.formData();

  const model = String(form.get("model") ?? "");
  if (!isVisionModel(model)) return { error: "Pick one of the offered models." };

  const image = form.get("image");
  if (!(image instanceof File) || image.size === 0) {
    return { error: "Choose a photo to scan." };
  }
  if (image.size > MAX_UPLOAD_BYTES) {
    return { error: "That photo is too large — 8 MB is the limit after resizing." };
  }
  if (!isMediaType(image.type)) {
    return { error: "That file is not an image the API can read." };
  }

  const width = Number(form.get("width"));
  const height = Number(form.get("height"));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return { error: "The photo's dimensions were missing — reselect the photo and try again." };
  }

  const rawStatus = String(form.get("status") ?? "");
  const status = isLibraryStatus(rawStatus) ? rawStatus : "read";

  const bytes = Buffer.from(await image.arrayBuffer());

  const db = getDb();
  let extraction;
  try {
    extraction = await extractBooks(
      { data: bytes.toString("base64"), mediaType: image.type },
      { model },
    );
  } catch (e) {
    if (e instanceof VisionError) {
      // A refusal or a truncated response was still billed. Record it before reporting.
      if (e.usage) recordVisionUsage(db, e.usage, 0);
      return { error: ERROR_COPY[e.kind] };
    }
    throw e;
  }

  const { books, usage } = extraction;

  if (!books.length) {
    // Charged either way, so it belongs in the total — with no batch to name.
    recordVisionUsage(db, usage, 0);
    return { empty: true as const };
  }

  // Batch first, so the usage record can name it and the review page can price the scan.
  const { batchId } = createBatchFromPhoto(db, books, { bytes, width, height });
  recordVisionUsage(db, usage, books.length, batchId);
  await processBatch(db, batchId, getProviders(db));

  return redirect(`/scan/${batchId}?status=${status}`);
}

export default function ScanPage() {
  return <PageHeader title="Scan" />;
}
