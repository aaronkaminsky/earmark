const FREE_TRIES = 5;
const FIRST_WAIT_MS = 30_000;
const MAX_WAIT_MS = 15 * 60_000;

/**
 * Slows password guessing: five wrong tries, then a wait after each that doubles from 30 seconds to 15 minutes. One
 * count for everyone, because behind a proxy every visitor looks the same. It stops new logins, not people already
 * logged in. A quarter hour without a wrong try after the wait, a right password, or a restart starts it over.
 */
export function createLoginThrottle(now: () => number = Date.now) {
  let wrong = 0;
  let until = 0;
  return {
    /** How long to wait before the next try, in milliseconds; 0 when a try is allowed now. */
    waitMs(): number {
      if (wrong && now() > until + MAX_WAIT_MS) wrong = 0;
      return Math.max(0, until - now());
    },
    failed(): void {
      wrong++;
      until = now() + (wrong < FREE_TRIES ? 0 : Math.min(FIRST_WAIT_MS * 2 ** (wrong - FREE_TRIES), MAX_WAIT_MS));
    },
    succeeded(): void {
      wrong = 0;
      until = 0;
    },
  };
}

export const waitText = (ms: number) => {
  const [n, unit] = ms > 60_000 ? [Math.ceil(ms / 60_000), "minute"] : [Math.ceil(ms / 1000), "second"];
  return `Too many wrong passwords. Try again in ${n} ${unit}${n === 1 ? "" : "s"}.`;
};
