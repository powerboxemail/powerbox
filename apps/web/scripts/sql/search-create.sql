-- Rebuilds the search index (see migrations/0009_search.sql). Triggers come
-- before the backfill so mail arriving meanwhile is never missed; the backfill
-- replaces by rowid, so running this twice is harmless.
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  id UNINDEXED,
  subject,
  sender,
  sender_name,
  recipient,
  body,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT OR REPLACE INTO messages_fts(rowid, id, subject, sender, sender_name, recipient, body)
  VALUES (new.rowid, new.id, new.subject, new.sender, coalesce(new.sender_name, ''), new.recipient, substr(new.body, 1, 65536));
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid AND id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_update AFTER UPDATE OF subject, sender, sender_name, recipient, body ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid AND id = old.id;
  INSERT OR REPLACE INTO messages_fts(rowid, id, subject, sender, sender_name, recipient, body)
  VALUES (new.rowid, new.id, new.subject, new.sender, coalesce(new.sender_name, ''), new.recipient, substr(new.body, 1, 65536));
END;

INSERT OR REPLACE INTO messages_fts(rowid, id, subject, sender, sender_name, recipient, body)
  SELECT rowid, id, subject, sender, coalesce(sender_name, ''), recipient, substr(body, 1, 65536)
  FROM messages;
