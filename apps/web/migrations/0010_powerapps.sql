-- Powerapps: apps that run in Dynamic Workers, their effects, knowledge and
-- memory, plus the Quarantine folder, labels and banners they write.

-- Messages gain the quarantine folder and per-message metadata (signals and a
-- few headers, as JSON). SQLite can't change a CHECK constraint, so the table
-- is rebuilt. Rowids are kept, so the search index still lines up.
DROP TRIGGER messages_fts_insert;
DROP TRIGGER messages_fts_delete;
DROP TRIGGER messages_fts_update;
CREATE TABLE messages_new (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL REFERENCES addresses(address),
  folder TEXT NOT NULL CHECK(folder IN ('inbox','sent','archive','outbox','quarantine')),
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
  meta TEXT
);
INSERT INTO messages_new(rowid,id,address,folder,sender,recipient,subject,body,created_at,unread,starred,raw_key,internet_id,reply_id,reply_to,thread_id,delivery,attachments,sender_name,content_key)
  SELECT rowid,id,address,folder,sender,recipient,subject,body,created_at,unread,starred,raw_key,internet_id,reply_id,reply_to,thread_id,delivery,attachments,sender_name,content_key FROM messages;
DROP TABLE messages;
ALTER TABLE messages_new RENAME TO messages;
CREATE INDEX messages_folder_time ON messages(folder,created_at DESC,id DESC);
CREATE INDEX messages_thread ON messages(thread_id,created_at);
CREATE INDEX messages_internet ON messages(address,internet_id);
CREATE INDEX messages_address_folder ON messages(address, folder, created_at DESC);
CREATE INDEX messages_starred_time ON messages(starred, created_at DESC, id DESC);
CREATE INDEX messages_address_time ON messages(address, created_at DESC, id DESC);

CREATE TABLE message_labels (
  message_id TEXT NOT NULL,
  label TEXT NOT NULL COLLATE NOCASE,
  app_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, label)
);
CREATE INDEX message_labels_label ON message_labels(label, message_id);

-- Banners apps put on a message.
CREATE TABLE message_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  tone TEXT NOT NULL CHECK(tone IN ('info','success','warning','danger')),
  title TEXT NOT NULL,
  body TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX message_notes_message ON message_notes(message_id);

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

-- One row per installed app. Built-in apps run their template's current code;
-- custom apps keep theirs here, with history in app_versions.
CREATE TABLE apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  template TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  manifest TEXT NOT NULL,
  code TEXT,
  code_hash TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'dry-run' CHECK(mode IN ('off','dry-run','draft','autopilot')),
  granted TEXT NOT NULL DEFAULT '[]',
  addresses TEXT NOT NULL DEFAULT '["*"]',
  network TEXT NOT NULL DEFAULT '[]',
  forward_to TEXT NOT NULL DEFAULT '[]',
  settings TEXT NOT NULL DEFAULT '{}',
  autopilot TEXT NOT NULL DEFAULT '{"minConfidence":0.8,"intents":[]}',
  ai_daily_limit INTEGER NOT NULL DEFAULT 500,
  last_run_at INTEGER,
  last_error TEXT,
  last_error_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE app_versions (
  app_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  manifest TEXT NOT NULL,
  code TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, version)
);

-- Every effect an app produced: applied, previewed, refused or undone.
CREATE TABLE app_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  event TEXT NOT NULL,
  message_id TEXT,
  effect TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('applied','dry-run','downgraded','blocked','failed','undone')),
  detail TEXT,
  undo TEXT
);
CREATE INDEX app_activity_app ON app_activity(app_id, at DESC);
CREATE INDEX app_activity_message ON app_activity(message_id, app_id);

-- One row per handler call, with the app's own log lines.
CREATE TABLE app_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  event TEXT NOT NULL,
  message_id TEXT,
  duration_ms INTEGER NOT NULL,
  effects INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  logs TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX app_runs_app ON app_runs(app_id, at DESC);

CREATE TABLE app_storage (
  app_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, key)
);

CREATE TABLE app_usage (
  app_id TEXT NOT NULL,
  day TEXT NOT NULL,
  events INTEGER NOT NULL DEFAULT 0,
  ai_calls INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, day)
);

-- Knowledge: pages, sites, pasted text, files and conversations, split into
-- chunks that are searched by keyword here and by meaning in Vectorize.
CREATE TABLE app_sources (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('page','site','text','file','thread')),
  title TEXT NOT NULL,
  url TEXT,
  r2_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','indexing','ready','failed')),
  error TEXT,
  chunks INTEGER NOT NULL DEFAULT 0,
  refresh_hours INTEGER,
  refreshed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX app_sources_app ON app_sources(app_id, created_at);

CREATE TABLE app_chunks (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX app_chunks_source ON app_chunks(source_id, idx);

CREATE VIRTUAL TABLE app_chunks_fts USING fts5(
  id UNINDEXED,
  app_id UNINDEXED,
  text,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '3'
);
CREATE TRIGGER app_chunks_fts_insert AFTER INSERT ON app_chunks BEGIN
  INSERT INTO app_chunks_fts(rowid, id, app_id, text) VALUES (new.rowid, new.id, new.app_id, new.text);
END;
CREATE TRIGGER app_chunks_fts_delete AFTER DELETE ON app_chunks BEGIN
  DELETE FROM app_chunks_fts WHERE rowid = old.rowid AND id = old.id;
END;

-- Lessons an app follows: written by the owner, learned from the owner's
-- edits to the app's drafts, or saved by the app itself.
CREATE TABLE app_memory (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  fact TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('owner','learned','app')),
  source TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX app_memory_app ON app_memory(app_id, created_at DESC);

-- Drafts an app wrote, with its original text, to learn from the owner's edits.
CREATE TABLE app_drafts (
  draft_id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  original TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX app_drafts_message ON app_drafts(app_id, message_id);

CREATE TABLE app_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  message_id TEXT,
  thread_id TEXT,
  folder TEXT,
  read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX app_notifications_time ON app_notifications(read, at DESC);

CREATE TABLE app_panel_cache (
  app_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  cards TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (app_id, message_id)
);

-- Builder conversations, kept so a reload doesn't lose the work.
CREATE TABLE app_builds (
  id TEXT PRIMARY KEY,
  app_id TEXT,
  messages TEXT NOT NULL DEFAULT '[]',
  code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Workspace-wide Powerapps settings: pause switch, models, time zone,
-- quarantine retention.
CREATE TABLE app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
