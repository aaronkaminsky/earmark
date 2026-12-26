ALTER TABLE `work` ADD `poster_url` text;
--> statement-breakpoint
ALTER TABLE `work` ADD `episode_count` integer;
--> statement-breakpoint
ALTER TABLE `work` ADD `episode_count_own` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `library_entry` ADD `last_episode` integer;
