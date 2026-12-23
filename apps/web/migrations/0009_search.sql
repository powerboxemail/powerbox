-- Full-text search over messages (SQLite FTS5). The index keeps its own copy
-- of the searchable text (body capped at 64k characters) and results join
-- back on id. Its rowid mirrors messages.rowid for fast updates; the id check
-- means a rowid that ever changed can only leave a stale entry (which the join
-- drops), never remove another message's. Triggers keep it in step.
CREATE VIRTUAL TABLE messages_fts USING fts5(
  id UNINDEXED,
  subject,
  sender,
  sender_name,
  recipient,
  body,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

INSERT INTO messages_fts(rowid, id, subject, sender, sender_name, recipient, body)
  SELECT rowid, id, subject, sender, coalesce(sender_name, ''), recipient, substr(body, 1, 65536)
  FROM messages;

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT OR REPLACE INTO messages_fts(rowid, id, subject, sender, sender_name, recipient, body)
  VALUES (new.rowid, new.id, new.subject, new.sender, coalesce(new.sender_name, ''), new.recipient, substr(new.body, 1, 65536));
END;

CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid AND id = old.id;
END;

CREATE TRIGGER messages_fts_update AFTER UPDATE OF subject, sender, sender_name, recipient, body ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid AND id = old.id;
  INSERT OR REPLACE INTO messages_fts(rowid, id, subject, sender, sender_name, recipient, body)
  VALUES (new.rowid, new.id, new.subject, new.sender, coalesce(new.sender_name, ''), new.recipient, substr(new.body, 1, 65536));
END;

-- Filters that run without text (is:unread, is:starred, by address).
CREATE INDEX messages_starred_time ON messages(starred, created_at DESC, id DESC);
CREATE INDEX messages_address_time ON messages(address, created_at DESC, id DESC);
