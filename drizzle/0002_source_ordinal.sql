ALTER TABLE `consumption_event` ADD `source_ordinal` integer;
--> statement-breakpoint
UPDATE consumption_event
SET source_ordinal = CAST(json_extract(raw_data, '$.record_num') AS INTEGER)
WHERE source = 'sjpl' AND raw_data IS NOT NULL AND json_valid(raw_data)
  AND json_extract(raw_data, '$.record_num') IS NOT NULL;
--> statement-breakpoint
UPDATE work SET
  media_type = 'movie',
  title = trim(replace(title, '[videorecording]', ''))
WHERE title LIKE '%[videorecording]%';