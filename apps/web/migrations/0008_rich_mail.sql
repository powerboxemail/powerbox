-- Any number of drafts per owner, with a version for safe concurrent edits.
CREATE TABLE drafts_v2 (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  content TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
INSERT INTO drafts_v2(id, owner, content, version, updated_at)
  SELECT json_extract(content, '$.id'), owner, content, 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)
  FROM drafts WHERE json_extract(content, '$.id') IS NOT NULL;
DROP TABLE drafts;
ALTER TABLE drafts_v2 RENAME TO drafts;
CREATE INDEX drafts_owner ON drafts(owner, updated_at DESC);

-- Files attached to drafts, stored in R2 under uploads/<id>.
CREATE TABLE uploads (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX uploads_draft ON uploads(draft_id);

-- Sent messages keep their HTML, recipients and attachments in R2.
ALTER TABLE messages ADD COLUMN content_key TEXT;

-- Senders whose remote images load automatically (through the proxy).
CREATE TABLE trusted_senders (
  sender TEXT PRIMARY KEY COLLATE NOCASE,
  created_at INTEGER NOT NULL
);

-- An HTML signature per address.
ALTER TABLE addresses ADD COLUMN signature TEXT;
