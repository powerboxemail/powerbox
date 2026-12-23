-- One audit log for the whole workspace: who did what, when, from where.
-- `api_audit_log` is copied into it; the old table stays so the version before
-- this one keeps working through a deploy or a rollback. `audit_log` still
-- holds the short activity list on each Cloudflare account's page.
CREATE TABLE audit_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  via TEXT NOT NULL,
  key_id TEXT,
  category TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  status TEXT NOT NULL CHECK(status IN ('ok','denied','error')),
  detail TEXT,
  ip TEXT,
  agent TEXT
);
CREATE INDEX audit_events_at ON audit_events(at);
CREATE INDEX audit_events_category ON audit_events(category, seq);
CREATE INDEX audit_events_actor ON audit_events(actor COLLATE NOCASE, seq);

INSERT INTO audit_events(at, actor, via, key_id, category, action, target, status, detail)
SELECT at, actor, via, key_id, category, action, target, status, detail FROM (
  SELECT created_at AS at, actor,
    CASE WHEN key_id IS NOT NULL THEN 'api-key' ELSE 'web' END AS via,
    key_id,
    CASE WHEN action LIKE 'api_key.%' THEN 'developers' ELSE 'api' END AS category,
    action, target,
    CASE WHEN status IN ('ok','denied','error') THEN status ELSE 'error' END AS status,
    detail
  FROM api_audit_log
  UNION ALL
  SELECT at, actor, 'web', NULL, 'accounts', 'account.change', account_id, 'ok',
    action || coalesce(': ' || detail, '')
  FROM audit_log
) ORDER BY at;

-- Entries never change, and only ones past the retention window can go.
CREATE TRIGGER audit_events_fixed BEFORE UPDATE ON audit_events BEGIN
  SELECT RAISE(ABORT, 'Audit entries cannot be changed.');
END;
CREATE TRIGGER audit_events_kept BEFORE DELETE ON audit_events
WHEN OLD.at > CAST(unixepoch('subsec') * 1000 AS INTEGER) - 31536000000 BEGIN
  SELECT RAISE(ABORT, 'Audit entries are kept for a year.');
END;

-- Messages to send later. The message itself stays in `drafts`, locked while
-- it has a row here. `next_at` is when to try next: the chosen time, a retry,
-- or while sending, when the attempt counts as lost.
CREATE TABLE scheduled_sends (
  draft_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  send_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'scheduled' CHECK(state IN ('scheduled','sending','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  key_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX scheduled_sends_due ON scheduled_sends(state, next_at);
CREATE INDEX scheduled_sends_owner ON scheduled_sends(owner, send_at);
