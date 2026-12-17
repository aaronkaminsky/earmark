ALTER TABLE `series_work` ADD `kind` text;
--> statement-breakpoint
CREATE TABLE `duplicate_dismissal` (
  `work_a` integer NOT NULL,
  `work_b` integer NOT NULL,
  `created_at` text DEFAULT (datetime('now')) NOT NULL,
  PRIMARY KEY(`work_a`, `work_b`)
);
