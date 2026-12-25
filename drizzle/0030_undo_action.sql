CREATE TABLE `undo_action` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`label` text NOT NULL,
	`path` text NOT NULL,
	`changes` text NOT NULL,
	`created_at` text NOT NULL
);
