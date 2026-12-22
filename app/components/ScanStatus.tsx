import { Spinner } from "./Spinner";

export type ScanPhase = "idle" | "preparing" | "scanning";

/** What the Scan page says while it works: resizing the photo, then waiting on the scan. */
export function ScanStatus({ phase }: { phase: ScanPhase }) {
  if (phase === "idle") return null;
  const headline = phase === "preparing" ? "Preparing photo…" : "Reading the photo and looking up books…";
  return (
    <div className="flex flex-col items-center gap-2 text-center text-sm">
      <Spinner label={headline} className="text-orange-600 dark:text-orange-400" />
      <p className="font-medium text-gray-700 dark:text-gray-200">{headline}</p>
      {phase === "scanning" ? (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          This can take up to a minute. You can leave; the result will wait under Scans waiting for review.
        </p>
      ) : null}
    </div>
  );
}
