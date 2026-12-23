CREATE TABLE addresses (
  address TEXT PRIMARY KEY COLLATE NOCASE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  route_id TEXT
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL REFERENCES addresses(address),
  folder TEXT NOT NULL CHECK(folder IN ('inbox','sent','archive','outbox')),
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
  attachments TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX messages_folder_time ON messages(folder,created_at DESC,id DESC);
CREATE INDEX messages_thread ON messages(thread_id,created_at);
CREATE INDEX messages_internet ON messages(address,internet_id);
CREATE TABLE drafts (
  owner TEXT PRIMARY KEY,
  content TEXT NOT NULL
);
