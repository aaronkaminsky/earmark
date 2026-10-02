ALTER TABLE `release` ADD `match_key` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `release` ADD `origin` text DEFAULT 'sweep' NOT NULL;--> statement-breakpoint
DELETE FROM `release` WHERE `state` IN ('new', 'seen');--> statement-breakpoint
UPDATE `release` SET `match_key` = app_match_key(`title`, json_extract(`raw_data`, '$.authors[0]'));--> statement-breakpoint
DELETE FROM `release` WHERE `id` NOT IN (
  SELECT `id` FROM (
    SELECT `id`, ROW_NUMBER() OVER (
      PARTITION BY `follow_id`, `match_key`
      ORDER BY (`state` = 'added') DESC, (`state` = 'dismissed') DESC, `id` ASC
    ) rn FROM `release`
  ) WHERE rn = 1
);--> statement-breakpoint
DROP INDEX `release_ref`;--> statement-breakpoint
CREATE UNIQUE INDEX `release_match` ON `release` (`follow_id`,`match_key`);
