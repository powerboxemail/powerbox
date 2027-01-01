CREATE TABLE IF NOT EXISTS inbox_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  address TEXT,
  match_from TEXT,
  match_to TEXT,
  match_subject TEXT,
  match_has_attachment INTEGER,
  action_folder TEXT,
  action_label TEXT,
  action_mark_read INTEGER NOT NULL DEFAULT 0,
  action_star INTEGER NOT NULL DEFAULT 0,
  action_mute INTEGER NOT NULL DEFAULT 0,
  action_assign TEXT,
  stop_processing INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS inbox_rules_order
  ON inbox_rules(enabled, position, created_at);
