CREATE TABLE `gap_ignore` (
  `kind` text NOT NULL,
  `work_id` integer NOT NULL,
  `series_id` integer DEFAULT 0 NOT NULL,
  `created_at` text DEFAULT (datetime('now')) NOT NULL,
  PRIMARY KEY(`kind`, `work_id`, `series_id`)
);
