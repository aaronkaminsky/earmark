CREATE VIRTUAL TABLE search_index USING fts5(entity_type, entity_id UNINDEXED, content);
--> statement-breakpoint
CREATE TRIGGER work_fts_ai AFTER INSERT ON work BEGIN
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('work', new.id, new.title);
END;
--> statement-breakpoint
CREATE TRIGGER work_fts_au AFTER UPDATE OF title ON work BEGIN
  DELETE FROM search_index WHERE entity_type='work' AND entity_id=old.id;
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('work', new.id, new.title);
END;
--> statement-breakpoint
CREATE TRIGGER work_fts_ad AFTER DELETE ON work BEGIN
  DELETE FROM search_index WHERE entity_type='work' AND entity_id=old.id;
END;
--> statement-breakpoint
CREATE TRIGGER creator_fts_ai AFTER INSERT ON creator BEGIN
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('creator', new.id, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER creator_fts_au AFTER UPDATE OF name ON creator BEGIN
  DELETE FROM search_index WHERE entity_type='creator' AND entity_id=old.id;
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('creator', new.id, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER creator_fts_ad AFTER DELETE ON creator BEGIN
  DELETE FROM search_index WHERE entity_type='creator' AND entity_id=old.id;
END;
--> statement-breakpoint
CREATE TRIGGER series_fts_ai AFTER INSERT ON series BEGIN
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('series', new.id, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER series_fts_au AFTER UPDATE OF name ON series BEGIN
  DELETE FROM search_index WHERE entity_type='series' AND entity_id=old.id;
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('series', new.id, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER series_fts_ad AFTER DELETE ON series BEGIN
  DELETE FROM search_index WHERE entity_type='series' AND entity_id=old.id;
END;
--> statement-breakpoint
CREATE TRIGGER entry_fts_ai AFTER INSERT ON library_entry WHEN new.notes IS NOT NULL BEGIN
  INSERT INTO search_index(entity_type, entity_id, content) VALUES ('library_entry', new.id, new.notes);
END;
--> statement-breakpoint
CREATE TRIGGER entry_fts_au AFTER UPDATE OF notes ON library_entry BEGIN
  DELETE FROM search_index WHERE entity_type='library_entry' AND entity_id=old.id;
  INSERT INTO search_index(entity_type, entity_id, content)
    SELECT 'library_entry', new.id, new.notes WHERE new.notes IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER entry_fts_ad AFTER DELETE ON library_entry BEGIN
  DELETE FROM search_index WHERE entity_type='library_entry' AND entity_id=old.id;
END;
