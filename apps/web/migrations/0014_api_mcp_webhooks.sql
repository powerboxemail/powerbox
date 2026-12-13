-- Wave 4: Scoped Email API keys, daily key quotas, audit log, and signed webhooks.
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('read-only', 'draft-only', 'send-guarded')),
  addresses_json TEXT,
  recipient_allowlist_json TEXT,
  max_sends_per_day INTEGER,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_keys_active ON api_keys(revoked_at, created_at DESC);

CREATE TABLE IF NOT EXISTS api_key_usage (
  key_id TEXT NOT NULL,
  day TEXT NOT NULL,
  sends INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day)
);

CREATE TABLE IF NOT EXISTS api_audit_log (
  id TEXT PRIMARY KEY,
  key_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  status TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_audit_created ON api_audit_log(created_at DESC);

CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events_json TEXT NOT NULL,
  address_filter TEXT,
  domain_filter TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhooks_active ON webhooks(active, created_at DESC);
