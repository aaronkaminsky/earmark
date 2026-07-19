CREATE TABLE `series_merge_undo` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_name` text NOT NULL,
	`source_media_type` text NOT NULL,
	`target_series_id` integer NOT NULL,
	`moved_work_ids` text NOT NULL,
	`repointed_follow_id` integer,
	`deleted_follow_status` text,
	`deleted_follow_last_checked_at` text,
	`moved_release_ids` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`target_series_id`) REFERENCES `series`(`id`) ON UPDATE no action ON DELETE no action
);
