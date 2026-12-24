/**
 * The hosts whose forms are accepted besides the app's own, from APP_URL: the one https address a proxy such as
 * `tailscale serve` gives the app. The proxy forwards over plain HTTP, so React Router would refuse them as forged.
 * Throws on anything else, since React Router reads a * here as a wildcard and a wrong host would just do nothing.
 */
export function allowedOriginHosts(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== "https:" || !/^[a-z0-9.-]+$/.test(url.hostname) || url.pathname !== "/" || url.search || url.hash || url.username) {
    throw new Error(`APP_URL must be one address like https://earmark.your-network.ts.net, not "${value}"`);
  }
  return [url.host];
}
