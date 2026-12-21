const STATUS_LABELS: Record<string, string> = {
  want_to_read: "want to read",
  in_progress: "in progress",
  read: "read",
  abandoned: "abandoned",
  excluded: "excluded",
};
export const statusLabel = (status: string | null) => (status == null ? "not read" : STATUS_LABELS[status] ?? status);
