import { useEffect } from "react";
import { Form, Link, useNavigation, useRevalidator } from "react-router";
import type { ReleaseCheckState } from "../lib/release-check";
import { providerLabels } from "../providers/outage";
import { Button } from "./Button";

const REFRESH_MS = 2000;

/** While a check runs, reloads the page's data every couple of seconds so progress and new
 *  releases show up without a manual refresh. Stops as soon as the loader says it's idle. */
export function useRefreshWhileChecking(state: ReleaseCheckState) {
  const { revalidate } = useRevalidator();
  const running = state.kind === "running";
  // An interval rather than a timeout re-armed on new data: one failed refresh (server restarting,
  // a network blip) would otherwise leave nothing to schedule the next.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void revalidate(), REFRESH_MS);
    return () => clearInterval(t);
  }, [running, revalidate]);
}

function progressText(state: Extract<ReleaseCheckState, { kind: "running" }>) {
  return state.total ? `Checking… ${state.done} of ${state.total} follows` : "Checking…";
}

function FailureDetails({ state }: { state: Extract<ReleaseCheckState, { kind: "idle" }> }) {
  const run = state.lastRun;
  if (!run) return null;
  if (run.status === "failed") {
    return (
      <details className="text-xs text-gray-600 dark:text-gray-400">
        <summary className="cursor-pointer">Details</summary>
        <p className="mt-1 whitespace-pre-wrap">{run.error}</p>
      </details>
    );
  }
  if (run.failureCount === 0) return null;
  const hidden = run.failureCount - run.failed.length;
  return (
    <details className="text-xs text-gray-600 dark:text-gray-400">
      <summary className="cursor-pointer">Details</summary>
      <ul className="mt-1 space-y-0.5">
        {run.failed.map((f, i) => (
          <li key={`${f.follow}-${i}`}>
            <span className="font-medium">{f.follow}</span>: {f.error}
            {f.unavailable.length ? ` (${providerLabels(f.unavailable)} unavailable)` : ""}
          </li>
        ))}
        {hidden > 0 ? <li>…and {hidden} more</li> : null}
      </ul>
    </details>
  );
}

function idleSummary(state: Extract<ReleaseCheckState, { kind: "idle" }>) {
  const run = state.lastRun;
  if (run?.status === "failed") return "last check failed";
  const checked = state.lastCheckedAt ? `last checked ${state.lastCheckedAt.slice(0, 10)}` : "never checked";
  if (run?.status === "done" && run.failureCount > 0) {
    return `${checked} · ${run.failureCount} of ${run.total} follows failed`;
  }
  return checked;
}

/** The Check button plus its status line, shared by /releases and /follows. */
export function ReleaseCheckControl({ state }: { state: ReleaseCheckState }) {
  useRefreshWhileChecking(state);
  const navigation = useNavigation();
  const starting = navigation.state !== "idle" && navigation.formData?.get("intent") === "check";
  return (
    <div className="flex flex-col items-end gap-1">
      <Form method="post" preventScrollReset className="flex items-center gap-2">
        <input type="hidden" name="intent" value="check" />
        {state.kind === "running" ? (
          <Button type="button" variant="secondary" disabled aria-live="polite">{progressText(state)}</Button>
        ) : (
          <>
            <Button type="submit" variant="secondary" disabled={starting}>
              {starting ? "Starting…" : "Check for new releases"}
            </Button>
            <span className="text-xs text-gray-500 dark:text-gray-400">{idleSummary(state)}</span>
          </>
        )}
      </Form>
      {state.kind === "idle" ? <FailureDetails state={state} /> : null}
    </div>
  );
}

/** The dashboard's one-line version: shown only while a check runs or when the last one had
 *  failures, linking to /tidy for the details. */
export function ReleaseCheckNotice({ state }: { state: ReleaseCheckState }) {
  useRefreshWhileChecking(state);
  let text: string | null = null;
  if (state.kind === "running") {
    text = state.total ? `Checking for new releases… ${state.done} of ${state.total} follows` : "Checking for new releases…";
  }
  else if (state.lastRun?.status === "failed") text = "The last release check failed.";
  else if (state.lastRun?.status === "done" && state.lastRun.failureCount > 0) {
    text = `Last release check: ${state.lastRun.failureCount} of ${state.lastRun.total} follows failed.`;
  }
  if (!text) return null;
  return (
    <p aria-live="polite" className="mb-4 text-sm text-gray-600 dark:text-gray-400">
      {text}{" "}
      {state.kind === "idle" ? (
        <Link to="/tidy" className="font-medium text-orange-600 hover:underline dark:text-orange-400">Details</Link>
      ) : null}
    </p>
  );
}
