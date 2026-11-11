CREATE TABLE `collection_content` (
	`collection_work_id` integer NOT NULL,
	`hardcover_book_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`collection_work_id`, `hardcover_book_id`),
	FOREIGN KEY (`collection_work_id`) REFERENCES `work`(`id`) ON UPDATE no action ON DELETE cascade
);
