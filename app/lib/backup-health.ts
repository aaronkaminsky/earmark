// Shared by backup.server.ts (which produces it) and the dashboard's BackupNotice (which renders
// it). No server imports here, so a component can use the type.

/** A good backup older than this, or none at all, makes the dashboard warn. */
export const BACKUP_STALE_HOURS = 36;

export type BackupHealth =
  | { kind: "ok"; lastOkAt: string }
  | { kind: "stale"; lastOkAt: string | null }
  | { kind: "failed"; at: string; error: string; lastOkAt: string | null };
