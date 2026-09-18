/**
 * The roles a creator can hold on a work. `work_creator.role` is plain text with no CHECK
 * constraint and `role` is part of the primary key, so this list is TypeScript-only — adding
 * to it needs no migration.
 *
 * This module is deliberately NOT `.server.ts`: the work page's role <Select> and the action
 * that validates its submission both need it. Same reason `app/providers/outage.ts` exists.
 *
 * "author" is first because it is the column's default and what all 1,169 existing rows say.
 */
export const WORK_CREATOR_ROLES = [
  "author", "illustrator", "artist", "colorist", "letterer", "translator", "editor",
] as const;

export type WorkCreatorRole = (typeof WORK_CREATOR_ROLES)[number];

export function isWorkCreatorRole(value: string): value is WorkCreatorRole {
  return (WORK_CREATOR_ROLES as readonly string[]).includes(value);
}
