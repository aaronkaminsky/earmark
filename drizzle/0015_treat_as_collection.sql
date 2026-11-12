ALTER TABLE `work` ADD `treat_as_collection` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `work` SET `treat_as_collection` = 1 WHERE `id` IN (SELECT `collection_work_id` FROM `collection_content`);
