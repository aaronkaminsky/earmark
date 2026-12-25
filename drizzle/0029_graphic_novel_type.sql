ALTER TABLE `work` ADD `comic_label` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `work` ADD `type_own` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `series` ADD `type_own` integer DEFAULT false NOT NULL;
