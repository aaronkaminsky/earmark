import { Form } from "react-router";
import { TRACK_MODES } from "../lib/series-groups";
import type { SeriesPageData } from "../routes/_app.series_.$id";
import { Button } from "./Button";
import { EditSection } from "./EditSection";
import { Input } from "./Input";

function HardcoverSetForm() {
  return (
    <Form method="post" preventScrollReset className="flex items-center gap-2">
      <input type="hidden" name="intent" value="hardcover_set" />
      <Input name="ref" placeholder="Hardcover series URL or id" aria-label="Hardcover series URL or id" />
      <Button type="submit" variant="secondary" size="sm">Use this Hardcover series</Button>
    </Form>
  );
}

/** Which Hardcover series this is, and whether it is tracked by volume or by issue. */
export function SeriesHardcover({ page: p }: {
  page: Pick<SeriesPageData, "hardcover" | "hardcoverAuthRejected" | "hardcoverError" | "compare" | "compareLoadable">;
}) {
  const trackMode = p.compare?.trackMode;
  // With the token rejected, only the choice that works on the saved list is left.
  if (!p.hardcover || (p.hardcoverAuthRejected && !trackMode)) return null;
  return (
    <EditSection
      id="hardcover" heading="Hardcover" defaultOpen={!!p.hardcoverError}
      summary={p.compareLoadable ? (
        <Form method="post" preventScrollReset>
          <input type="hidden" name="intent" value="compare_load" />
          <Button type="submit" variant="secondary" size="sm">Load Hardcover comparison</Button>
        </Form>
      ) : (
        <p className="text-gray-500 dark:text-gray-400">
          {p.compare ? "Comparing against Hardcover's list." : "Match this series to compare it with Hardcover's list."}
        </p>
      )}
    >
      {p.hardcoverAuthRejected ? null : <div className="flex flex-wrap items-center gap-2 text-gray-600 dark:text-gray-300">
        {p.hardcover.status === "matched" || p.hardcover.status === "manual" ? (
          <>
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="hardcover_unlink" />
              <Button type="submit" variant="secondary" size="sm">Unlink</Button>
            </Form>
            <details>
              <summary className="cursor-pointer text-xs">Use a different series…</summary>
              <HardcoverSetForm />
            </details>
          </>
        ) : (
          <>
            <Form method="post" preventScrollReset>
              <input type="hidden" name="intent" value="hardcover_match" />
              <Button type="submit" variant="secondary" size="sm">Match now</Button>
            </Form>
            <HardcoverSetForm />
          </>
        )}
      </div>}
      {trackMode ? (
        <Form method="post" preventScrollReset className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
          <input type="hidden" name="intent" value="set_track_mode" />
          <span>Track:</span>
          {TRACK_MODES.map((mode) => (
            <Button
              key={mode} type="submit" name="mode" value={mode} size="sm"
              variant={trackMode === mode ? "primary" : "secondary"} aria-pressed={trackMode === mode}
            >
              {mode === "volumes" ? "Volumes" : "Issues"}
            </Button>
          ))}
        </Form>
      ) : null}
    </EditSection>
  );
}
