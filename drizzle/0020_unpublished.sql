ALTER TABLE `work` ADD `unpublished` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `work` ADD `published_notice_at` text;
--> statement-breakpoint
UPDATE `work` SET `unpublished` = 1 WHERE `first_publication_year` > CAST(strftime('%Y', 'now') AS integer);
