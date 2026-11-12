CREATE TABLE `collection_story` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`collection_work_id` integer NOT NULL,
	`series_id` integer NOT NULL,
	`title` text NOT NULL,
	`position` real,
	`created_at` text NOT NULL,
	FOREIGN KEY (`collection_work_id`) REFERENCES `work`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`series_id`) REFERENCES `series`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `series_member_shown` (
	`series_id` integer NOT NULL,
	`hardcover_book_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`series_id`, `hardcover_book_id`),
	FOREIGN KEY (`series_id`) REFERENCES `series`(`id`) ON UPDATE no action ON DELETE cascade
);
