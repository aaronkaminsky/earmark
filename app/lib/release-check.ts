// Shapes shared by releases.server.ts (which produces them) and the Check button components
// (which render them). No server imports here, so a component can use the types.

/** One follow a check could not complete, as shown under the Check button. */
export type FollowFailure = { follow: string; error: string; unavailable: string[] };

export type ReleaseCheckState =
  | { kind: "running"; done: number; total: number; startedAt: string }
  | {
    kind: "idle";
    lastCheckedAt: string | null;
    lastRun:
      | null
      | { status: "done"; total: number; failureCount: number; failed: FollowFailure[] }
      | { status: "failed"; error: string };
  };
