-- Mail actions: Trash, Snooze, Mute and blocked senders.
--
-- Messages gain the trash and snoozed folders, so the table is rebuilt again
-- (SQLite can't change a CHECK constraint). Rowids are kept, so the search
-- index still lines up. New columns:
--   prior_folder   where a trashed or snoozed message goes back to
--   held_at        when it entered Trash or Quarantine; both empty themselves
--                  after a number of days counted from here, not from arrival
--   snoozed_until  when a snoozed message returns to the inbox
--   woke_at        when it last returned, so the conversation lists on top
DROP TRIGGER messages_fts_insert;
DROP TRIGGER messages_fts_delete;
DROP TRIGGER messages_fts_update;
CREATE TABLE messages_new (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL REFERENCES addresses(address),
  folder TEXT NOT NULL CHECK(folder IN ('inbox','sent','archive','outbox','quarantine','trash','snoozed')),
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  unread INTEGER NOT NULL DEFAULT 1,
  starred INTEGER NOT NULL DEFAULT 0,
  raw_key TEXT,
  internet_id TEXT,
  reply_id TEXT,
  reply_to TEXT,
  thread_id TEXT NOT NULL,
  delivery TEXT NOT NULL DEFAULT 'received',
  attachments TEXT NOT NULL DEFAULT '[]',
  sender_name TEXT,
  content_key TEXT,
  meta TEXT,
  prior_folder TEXT,
  held_at INTEGER,
  snoozed_until INTEGER,
  woke_at INTEGER
);
INSERT INTO messages_new(rowid,id,address,folder,sender,recipient,subject,body,created_at,unread,starred,raw_key,internet_id,reply_id,reply_to,thread_id,delivery,attachments,sender_name,content_key,meta)
  SELECT rowid,id,address,folder,sender,recipient,subject,body,created_at,unread,starred,raw_key,internet_id,reply_id,reply_to,thread_id,delivery,attachments,sender_name,content_key,meta FROM messages;
DROP TABLE messages;
ALTER TABLE messages_new RENAME TO messages;
CREATE INDEX messages_folder_time ON messages(folder,created_at DESC,id DESC);
CREATE INDEX messages_thread ON messages(thread_id,created_at);
CREATE INDEX messages_internet ON messages(address,internet_id);
CREATE INDEX messages_address_folder ON messages(address, folder, created_at DESC);
CREATE INDEX messages_starred_time ON messages(starred, created_at DESC, id DESC);
CREATE INDEX messages_address_time ON messages(address, created_at DESC, id DESC);
CREATE INDEX messages_snoozed ON messages(folder, snoozed_until);
CREATE INDEX messages_held ON messages(folder, held_at);
CREATE INDEX messages_sender ON messages(sender);

CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT OR REPLACE INTO messages_fts(rowid, id, subject, sender, sender_name, recipient, body)
  VALUES (new.rowid, new.id, new.subject, new.sender, coalesce(new.sender_name, ''), new.recipient, substr(new.body, 1, 65536));
END;

CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid AND id = old.id;
  DELETE FROM message_labels WHERE message_id = old.id;
  DELETE FROM message_notes WHERE message_id = old.id;
END;

CREATE TRIGGER messages_fts_update AFTER UPDATE OF subject, sender, sender_name, recipient, body ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid AND id = old.id;
  INSERT OR REPLACE INTO messages_fts(rowid, id, subject, sender, sender_name, recipient, body)
  VALUES (new.rowid, new.id, new.subject, new.sender, coalesce(new.sender_name, ''), new.recipient, substr(new.body, 1, 65536));
END;

-- Every way into Trash or Quarantine (you, an app, delivery) starts the clock.
CREATE TRIGGER messages_held_move AFTER UPDATE OF folder ON messages WHEN new.folder <> old.folder BEGIN
  UPDATE messages SET held_at = CASE WHEN new.folder IN ('trash','quarantine') THEN CAST(unixepoch('subsec') * 1000 AS INTEGER) ELSE NULL END
  WHERE id = new.id;
END;

CREATE TRIGGER messages_held_insert AFTER INSERT ON messages WHEN new.folder IN ('trash','quarantine') AND new.held_at IS NULL BEGIN
  UPDATE messages SET held_at = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE id = new.id;
END;

-- Muted conversations: new replies skip the inbox.
CREATE TABLE muted_threads (
  thread_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- Blocked senders: an address, or a whole domain as '@example.com'. Their mail
-- is still accepted (rejecting it would confirm the address exists) and goes
-- straight to Trash, where it can be recovered until Trash empties itself.
CREATE TABLE blocked_senders (
  pattern TEXT PRIMARY KEY COLLATE NOCASE,
  created_at INTEGER NOT NULL
);
