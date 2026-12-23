export type NtfyConfig = { server: string; topic: string; token?: string };
export type Push = { title: string; message: string };

const SEND_TIMEOUT_MS = 10_000;

/**
 * Sends one push. JSON to the server root rather than text to /topic: titles keep their accents, and the
 * topic, which works as a password, never sits in a URL. Errors say what failed without the topic, the
 * token, or the server's own words, since they end up in the log and on the Now page.
 */
export async function sendPush(c: NtfyConfig, p: Push, fetchFn: typeof fetch = fetch): Promise<void> {
  let res: Response;
  try {
    res = await fetchFn(`${c.server}/`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(c.token ? { authorization: `Bearer ${c.token}` } : {}) },
      body: JSON.stringify({ topic: c.topic, title: p.title, message: p.message }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    throw new Error("ntfy could not be reached");
  }
  await res.body?.cancel().catch(() => {});
  if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
}

/**
 * Waits until the server answers at all. launchd starts a missed job the moment the Mac wakes, often
 * before Wi-Fi is back. False when `timeoutMs` passes first.
 */
export async function waitForServer(
  c: NtfyConfig,
  { timeoutMs = 5 * 60_000, intervalMs = 10_000, fetchFn = fetch }: { timeoutMs?: number; intervalMs?: number; fetchFn?: typeof fetch } = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetchFn(`${c.server}/`, { method: "HEAD", signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
      await res.body?.cancel().catch(() => {});
      return true;
    } catch {
      if (Date.now() + intervalMs > deadline) return false;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
}
