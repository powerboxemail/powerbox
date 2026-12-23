-- Relays Powerbox deploys itself, zero-downtime secret rotation, token expiry
-- and an audit trail of changes made to Cloudflare accounts.
ALTER TABLE accounts ADD COLUMN managed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN relay_hash TEXT;
ALTER TABLE accounts ADD COLUMN relay_version TEXT;
ALTER TABLE accounts ADD COLUMN deployed_at INTEGER;
ALTER TABLE accounts ADD COLUMN previous_secret TEXT;
ALTER TABLE accounts ADD COLUMN previous_until INTEGER;
ALTER TABLE accounts ADD COLUMN fallback_forward TEXT;
ALTER TABLE accounts ADD COLUMN token_expires_at INTEGER;
CREATE UNIQUE INDEX accounts_cloudflare ON accounts(cloudflare_account) WHERE cloudflare_account IS NOT NULL;
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  account_id TEXT,
  action TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX audit_account ON audit_log(account_id, at DESC);
