export type UnavailableProvider = { provider: string; retryAfterMs: number };

const LABELS: Record<string, string> = {
  openlibrary: "Open Library",
  googlebooks: "Google Books",
  hardcover: "Hardcover",
  tmdb: "TMDB",
};

export function providerLabel(name: string): string {
  return LABELS[name] ?? name;
}

export function providerLabels(names: string[], joiner = "and"): string {
  const labels = names.map(providerLabel);
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} ${joiner} ${labels[labels.length - 1]}`;
}

export function retryHint(unavailable: UnavailableProvider[]): string {
  const ms = unavailable.reduce((max, u) => Math.max(max, u.retryAfterMs), 0);
  if (ms <= 0) return "shortly";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 2) return `in about ${Math.max(5, Math.round(ms / 1000))} seconds`;
  return `in about ${minutes} minutes`;
}

/** Partial results: which source is missing, and what you are looking at instead. */
export function outageNotice(unavailable: UnavailableProvider[], allProviders: string[]): string {
  const down = unavailable.map((u) => u.provider);
  const survivors = allProviders.filter((n) => !down.includes(n));
  const verb = unavailable.length === 1 ? "is" : "are";
  const head = `${providerLabels(down)} ${verb} unavailable, retrying ${retryHint(unavailable)}.`;
  return survivors.length ? `${head} Showing ${providerLabels(survivors)} results only.` : head;
}

/** Nothing came back at all. Falls back to the pre-existing copy when no provider can be named. */
export function outageFailureNotice(unavailable: UnavailableProvider[]): string {
  if (!unavailable.length) return "Couldn't reach the metadata provider. Try again in a moment.";
  return `Couldn't reach ${providerLabels(unavailable.map((u) => u.provider), "or")}. ` +
    `Try again ${retryHint(unavailable)}.`;
}

const PROVIDER_NAME_RE = /^[a-z0-9_-]{1,20}$/;

export function encodeUnavailable(unavailable: UnavailableProvider[]): string {
  return unavailable
    .filter((u) => PROVIDER_NAME_RE.test(u.provider))
    .map((u) => `${u.provider}:${Math.ceil(u.retryAfterMs / 1000)}`)
    .join(",");
}

/** Parses a `findUnavailable` query parameter. Anything hand-edited or malformed is dropped. */
export function parseUnavailable(raw: string | null): UnavailableProvider[] {
  if (!raw) return [];
  return raw.split(",").flatMap((part) => {
    const [provider, rawSeconds] = part.split(":");
    const seconds = Number(rawSeconds);
    if (!provider || !PROVIDER_NAME_RE.test(provider)) return [];
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) return [];
    return [{ provider, retryAfterMs: seconds * 1000 }];
  });
}
