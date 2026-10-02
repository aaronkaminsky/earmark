/**
 * Books first published before this year are not enqueued by the routine sweep.
 *
 * Applied when deciding what to INSERT, never when deciding what to display: a row that
 * entered the queue stays until it is acted on. Filtering the inbox by year would mean
 * that on 1 January every untriaged candidate from two years back silently disappeared.
 *
 * Uses UTC, not local time: the result must depend only on the Date instant given (or the
 * wall-clock instant when called with no argument), never on the host's timezone. Do not
 * "simplify" this to getFullYear() — that makes the year boundary flip at a different real
 * moment depending on where the process runs, which is exactly what broke this function's
 * own test in a UTC-8 environment.
 */
export function recencyFloor(now = new Date()): number {
  return now.getUTCFullYear() - 1;
}
