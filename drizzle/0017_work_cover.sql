ALTER TABLE `work` ADD `cover_url` text;
--> statement-breakpoint
ALTER TABLE `work` ADD `cover_source` text;
--> statement-breakpoint
ALTER TABLE `work` ADD `hardcover_cover_url` text;
--> statement-breakpoint
CREATE TABLE `work_cover_image` (
  `work_id` integer PRIMARY KEY NOT NULL REFERENCES `work`(`id`),
  `mime` text NOT NULL,
  `bytes` blob NOT NULL,
  `created_at` text DEFAULT (datetime('now')) NOT NULL
);
