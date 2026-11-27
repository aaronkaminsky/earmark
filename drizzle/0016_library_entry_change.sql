CREATE TABLE `library_entry_change` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `work_id` integer NOT NULL,
  `kind` text NOT NULL,
  `from_status` text,
  `to_status` text,
  `rating` integer,
  `at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `library_entry_change_work` ON `library_entry_change` (`work_id`, `id`);
--> statement-breakpoint
CREATE TRIGGER library_entry_change_ai AFTER INSERT ON library_entry BEGIN
  INSERT INTO library_entry_change (work_id, kind, to_status) VALUES (NEW.work_id, 'added', NEW.status);
END;
--> statement-breakpoint
CREATE TRIGGER library_entry_change_status AFTER UPDATE OF status ON library_entry
WHEN OLD.status IS NOT NEW.status BEGIN
  INSERT INTO library_entry_change (work_id, kind, from_status, to_status) VALUES (NEW.work_id, 'status', OLD.status, NEW.status);
END;
--> statement-breakpoint
CREATE TRIGGER library_entry_change_rating AFTER UPDATE OF rating ON library_entry
WHEN OLD.rating IS NOT NEW.rating BEGIN
  INSERT INTO library_entry_change (work_id, kind, rating) VALUES (NEW.work_id, 'rating', NEW.rating);
END;
--> statement-breakpoint
CREATE TRIGGER library_entry_change_notes AFTER UPDATE OF notes ON library_entry
WHEN OLD.notes IS NOT NEW.notes BEGIN
  INSERT INTO library_entry_change (work_id, kind) VALUES (NEW.work_id, 'note');
END;
--> statement-breakpoint
CREATE TRIGGER library_entry_change_move AFTER UPDATE OF work_id ON library_entry
WHEN OLD.work_id IS NOT NEW.work_id BEGIN
  UPDATE library_entry_change SET work_id = NEW.work_id WHERE work_id = OLD.work_id;
END;
--> statement-breakpoint
CREATE TRIGGER library_entry_change_ad AFTER DELETE ON library_entry BEGIN
  DELETE FROM library_entry_change WHERE work_id = OLD.work_id;
END;
