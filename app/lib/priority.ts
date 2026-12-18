/** How a library book is placed on Now's Up next. No priority (null) is the default placement. */
export const PRIORITIES = ["high", "low", "snoozed"] as const;
export type Priority = (typeof PRIORITIES)[number];

export function isPriority(v: string): v is Priority {
  return (PRIORITIES as readonly string[]).includes(v);
}

export const PRIORITY_LABEL: Record<Priority, string> = { high: "High", low: "Low", snoozed: "Snoozed" };
