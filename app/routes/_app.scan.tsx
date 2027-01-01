import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Form, Link, redirect, useActionData, useLoaderData, useNavigation, useSubmit } from "react-router";
import { Camera } from "lucide-react";
import type { Route } from "./+types/_app.scan";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { ScanStatus } from "../components/ScanStatus";
import { WaitingScans } from "../components/WaitingScans";
import { Select } from "../components/Select";
import { getDb } from "../db/client.server";
import { requireAuth } from "../lib/auth.server";
import { anthropicApiKey, defaultVisionModel, fixtureVision } from "../lib/config.server";
import { processBatch } from "../lib/import.server";
import { isLibraryStatus, SCAN_STATUSES } from "../lib/library-status";
import { statusWord } from "../lib/status-label";
import { createBatchFromPhoto, recordVisionUsage, totalVisionSpend, waitingScans } from "../lib/scan.server";
import { createLatest } from "../lib/latest";
import { resizeToJpeg, type Resized } from "../lib/resize-image";
import { MODEL_LABELS, PRICES, VISION_MODELS, estimateCost, formatUsd, isVisionModel } from "../lib/vision-pricing";
import { getProviders } from "../providers/index.server";
import { extractBooks, VisionError, type ImageMediaType, type VisionErrorKind } from "../providers/vision.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("Scan");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  return {
    // Fixture mode calls no API, so it needs no key — that is what lets the e2e run.
    configured: anthropicApiKey() !== undefined || fixtureVision(),
    defaultModel: defaultVisionModel(),
    models: VISION_MODELS.map((id) => ({ id, label: MODEL_LABELS[id], prices: PRICES[id] })),
    spend: totalVisionSpend(db),
    waiting: waitingScans(db),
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
  let batchId: number;
  try {
    ({ batchId } = createBatchFromPhoto(db, books, { bytes, width, height }));
  } catch (e) {
    // The API call above already happened and was already billed. Staging can still
    // fail (read-only volume, disk full, a misconfigured SCANS_DIR) — record the
    // spend with no batch to name rather than letting it go unrecorded.
    recordVisionUsage(db, usage, books.length);
    throw e;
  }
  recordVisionUsage(db, usage, books.length, batchId);
  await processBatch(db, batchId, getProviders(db));

  return redirect(`/scan/${batchId}?status=${status}`);
}

/** Matches the models' high-resolution ceiling, so stored pixels are what the model saw. */
const MAX_EDGE = 2576;
const JPEG_QUALITY = 0.85;

export default function ScanPage() {
  const { configured, defaultModel, models, spend, waiting } = useLoaderData<typeof loader>();
  const data = useActionData<typeof action>();
  const navigation = useNavigation();
  const submit = useSubmit();

  const [model, setModel] = useState(defaultModel);
  const [preview, setPreview] = useState<{ url: string; width: number; height: number; bytes: number } | null>(null);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const resized = useRef<Resized | null>(null);
  const picks = useRef(createLatest());
  // Lets a preview go once another replaces it or the page is left, and drops a photo still being prepared then.
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  useEffect(() => () => { picks.current.next(); }, []);

  const busy = navigation.state !== "idle";
  const phase = preparing ? "preparing" : busy ? "scanning" : "idle";

  if (!configured) {
    return (
      <div>
        <PageHeader title="Scan" />
        <EmptyState
          icon={Camera}
          tone="warning"
          message="Scanning needs ANTHROPIC_API_KEY. See the README for how to set it."
        />
      </div>
    );
  }

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    setPrepError(null);
    setPreparing(true);
    const id = picks.current.next();
    try {
      const out = await resizeToJpeg(file, MAX_EDGE, JPEG_QUALITY);
      if (!picks.current.isLatest(id)) return;
      resized.current = out;
      setPreview({ url: URL.createObjectURL(out.blob), width: out.width, height: out.height, bytes: out.blob.size });
    } catch (err) {
      if (!picks.current.isLatest(id)) return;
      resized.current = null;
      setPreview(null);
      setPrepError(err instanceof Error ? err.message : String(err));
    } finally {
      if (picks.current.isLatest(id)) setPreparing(false);
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const out = resized.current;
    if (!out) return;
    const body = new FormData(e.currentTarget);
    body.delete("photo"); // the original, full-size file — never sent
    body.set("image", out.blob, "scan.jpg");
    body.set("width", String(out.width));
    body.set("height", String(out.height));
    submit(body, { method: "post", encType: "multipart/form-data" });
  }

  return (
    <div>
      <PageHeader title="Scan" />

      {waiting.length > 0 ? (
        <section className="mb-6 max-w-md">
          <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            Scans waiting for review
          </h2>
          <WaitingScans scans={waiting} />
        </section>
      ) : null}

      <Form method="post" encType="multipart/form-data" onSubmit={onSubmit} className="max-w-md space-y-4">
        {/*
          Two inputs, not one. `capture` makes Android Chrome go straight to the
          camera with no way to reach an existing photo; without it, Chrome opens
          the media picker, which has no camera entry. Neither attribute alone
          offers both, so each route gets its own control.
        */}
        <div className="rounded-xl border-2 border-dashed border-gray-300 p-6 text-center dark:border-gray-700">
          {preparing ? (
            <div className="py-6"><ScanStatus phase="preparing" /></div>
          ) : preview ? (
            <div className={`relative mx-auto w-full max-w-xs ${busy ? "min-h-44" : ""}`}>
              <img src={preview.url} alt="" className={`mx-auto max-h-56 rounded-lg ${busy ? "opacity-40" : ""}`} />
              {busy ? (
                <div className="absolute inset-0 flex items-center justify-center overflow-auto rounded-lg bg-white/70 p-3 dark:bg-gray-900/70">
                  <ScanStatus phase="scanning" />
                </div>
              ) : null}
            </div>
          ) : (
            <span className="flex flex-col items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
              <Camera className="h-8 w-8" aria-hidden="true" />
              <span className="font-medium text-gray-700 dark:text-gray-200">Take a photo of a shelf</span>
            </span>
          )}
          <div className="mt-4 flex gap-2">
            <label className="flex-1 cursor-pointer rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 dark:border-gray-700 dark:text-gray-200">
              <input type="file" name="photo" accept="image/*" capture="environment" className="sr-only" onChange={onPick} />
              Camera
            </label>
            <label className="flex-1 cursor-pointer rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 dark:border-gray-700 dark:text-gray-200">
              <input type="file" name="photo" accept="image/*" className="sr-only" onChange={onPick} />
              Choose a photo
            </label>
          </div>
        </div>

        {preview ? (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {preview.width} × {preview.height} · {Math.round(preview.bytes / 1024)} KB after resizing
          </p>
        ) : null}

        <fieldset>
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            Model
          </legend>
          <div className="space-y-1.5">
            {models.map((m) => {
              const range = preview ? estimateCost(preview.width, preview.height, m.id) : null;
              return (
                <label
                  key={m.id}
                  className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm has-[:checked]:border-orange-500 has-[:checked]:bg-orange-50 dark:border-gray-700 dark:has-[:checked]:bg-orange-900/20"
                >
                  <input
                    type="radio"
                    name="model"
                    value={m.id}
                    checked={model === m.id}
                    onChange={() => setModel(m.id)}
                  />
                  {m.label}
                  <span className="ml-auto tabular-nums text-gray-500 dark:text-gray-400">
                    {range ? `${formatUsd(range.low)}–${formatUsd(range.high)}` : "—"}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <label className="block">
          <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            Add these as
          </span>
          <Select name="status" defaultValue="read" className="w-full">
            {SCAN_STATUSES.map((s) => <option key={s} value={s}>{statusWord(s, "book", "title")}</option>)}
          </Select>
        </label>

        <Button type="submit" disabled={!preview || busy || preparing} className="w-full">
          {busy ? "Scanning…" : "Scan"}
        </Button>

        <noscript>
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
            Scanning needs JavaScript: your browser resizes the photo before it is sent, so a scan
            cannot start without it. Enable JavaScript for this site, or{" "}
            <Link to="/add" className="underline">add books by searching</Link> in the meantime.
          </p>
        </noscript>

        {prepError ? (
          <p className="text-sm text-red-600 dark:text-red-400">{prepError}</p>
        ) : null}
        {data && "error" in data && data.error ? (
          <p className="text-sm text-red-600 dark:text-red-400">{data.error}</p>
        ) : null}
        {data && "empty" in data ? (
          <p className="text-sm text-amber-600 dark:text-amber-400">
            No books found in that photo. More light, straighter on, and closer to the spines
            usually fixes it.
          </p>
        ) : null}

        <p className="border-l-2 border-orange-500/50 pl-2 text-xs text-gray-500 dark:text-gray-400">
          Photos are sent to the Anthropic API.
        </p>
        {spend.scans > 0 ? (
          <p className="text-center text-xs text-gray-500 dark:text-gray-400">
            {formatUsd(spend.usd)} across {spend.scans} scan{spend.scans === 1 ? "" : "s"}
            {spend.since ? ` since ${spend.since.slice(0, 10)}` : ""}
          </p>
        ) : null}
      </Form>
    </div>
  );
}
