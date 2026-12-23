CREATE TABLE domains (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  zone_id TEXT,
  zone_name TEXT,
  catch_all INTEGER NOT NULL DEFAULT 0,
  sending_id TEXT,
  checks TEXT NOT NULL DEFAULT '{}',
  checked_at INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO domains(name, created_at)
  SELECT DISTINCT lower(substr(address, instr(address, '@') + 1)), CAST(unixepoch('subsec') * 1000 AS INTEGER)
  FROM addresses;
ALTER TABLE addresses ADD COLUMN display_name TEXT;
ALTER TABLE addresses ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE addresses ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
CREATE INDEX messages_address_folder ON messages(address, folder, created_at DESC);
