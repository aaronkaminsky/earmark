ALTER TABLE `work` ADD `is_collection` integer;
--> statement-breakpoint
UPDATE work SET is_collection = 1 WHERE treat_as_collection = 1;
--> statement-breakpoint
ALTER TABLE `work` DROP COLUMN `treat_as_collection`;
