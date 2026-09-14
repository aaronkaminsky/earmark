DROP INDEX `release_ref`;--> statement-breakpoint
CREATE UNIQUE INDEX `release_ref` ON `release` (`follow_id`,`provider`,`provider_ref`);