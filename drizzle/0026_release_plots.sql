ALTER TABLE `release` ADD `plot` text;
--> statement-breakpoint
ALTER TABLE `release` ADD `plot_source` text;
--> statement-breakpoint
ALTER TABLE `release` ADD `plot_tags` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `release` ADD `plot_checked_at` text;
