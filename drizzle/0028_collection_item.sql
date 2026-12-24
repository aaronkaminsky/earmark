CREATE TABLE `collection_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`collection_work_id` integer NOT NULL,
	`title` text NOT NULL,
	`position` real,
	`work_id` integer,
	`created_at` text NOT NULL,
	FOREIGN KEY (`collection_work_id`) REFERENCES `work`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`work_id`) REFERENCES `work`(`id`) ON UPDATE no action ON DELETE set null
);
