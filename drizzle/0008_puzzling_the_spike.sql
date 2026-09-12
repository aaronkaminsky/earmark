CREATE TABLE `follow_suppression` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`target_type` text NOT NULL,
	`target_id` integer NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `follow_suppression_target` ON `follow_suppression` (`target_type`,`target_id`);--> statement-breakpoint
INSERT OR IGNORE INTO `follow_suppression` (`target_type`, `target_id`)
SELECT f.`target_type`, f.`target_id`
FROM `follow` f
WHERE f.`status` = 'dropped'
  AND f.`last_checked_at` IS NULL
  AND NOT EXISTS (SELECT 1 FROM `release` r WHERE r.`follow_id` = f.`id`);--> statement-breakpoint
DELETE FROM `follow`
WHERE `status` = 'dropped'
  AND `last_checked_at` IS NULL
  AND NOT EXISTS (SELECT 1 FROM `release` r WHERE r.`follow_id` = `follow`.`id`);--> statement-breakpoint
UPDATE `follow` SET `status` = 'archived', `updated_at` = datetime('now')
WHERE `status` IN ('paused', 'dropped');--> statement-breakpoint
UPDATE `series_merge_undo` SET `deleted_follow_status` = 'archived'
WHERE `deleted_follow_status` IN ('paused', 'dropped');