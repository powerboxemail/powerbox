CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  relay_url TEXT,
  relay_secret TEXT,
  api_token TEXT,
  cloudflare_account TEXT,
  worker TEXT,
  status TEXT NOT NULL DEFAULT '{}',
  checked_at INTEGER,
  last_inbound_at INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO accounts(id, label, created_at) VALUES ('home', 'Main account', CAST(unixepoch('subsec') * 1000 AS INTEGER));
ALTER TABLE domains ADD COLUMN account_id TEXT NOT NULL DEFAULT 'home';
CREATE INDEX domains_account ON domains(account_id);
