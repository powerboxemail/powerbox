-- Wave 1 core schema: storage/send accounting, delta sync log, OAuth PKCE
-- device auth, idempotency keys, and push subscriptions.

ALTER TABLE messages ADD COLUMN raw_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN sent_by TEXT;

CREATE TABLE send_usage (
  day TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

-- Monotonic change log for cursor-based delta sync (GET /api/v1/sync).
CREATE TABLE sync_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK(op IN ('upsert','delete')),
  payload TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX sync_log_at ON sync_log(at);

CREATE TABLE sync_meta (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  pruned_through INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sync_meta(id, pruned_through) VALUES (1, 0);

-- Short-lived OAuth 2.0 PKCE authorization codes for native/CLI clients.
CREATE TABLE device_codes (
  code_hash TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  client_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX device_codes_expires ON device_codes(expires_at);

-- Long-lived Bearer + refresh tokens for signed-in native/CLI devices.
CREATE TABLE device_tokens (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  client_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  refresh_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX device_tokens_user ON device_tokens(user_email, created_at DESC);

-- Idempotent mutation replay cache for /api/v1/* POST requests (24h retention).
CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idempotency_keys_created ON idempotency_keys(created_at);

-- Registered push endpoints (Web Push VAPID now; APNs/FCM in Wave 2).
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  platform TEXT NOT NULL CHECK(platform IN ('web','apns','fcm')),
  endpoint TEXT NOT NULL,
  keys_json TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(actor, endpoint)
);
CREATE INDEX push_subscriptions_actor ON push_subscriptions(actor);
