-- One row for each message an app handles in the background. It keeps an app
-- from handling a message twice when the queue delivers it twice, and
-- remembers work to try again when the AI model was busy or the day's AI
-- calls ran out.
CREATE TABLE app_work (
  app_id TEXT NOT NULL,
  event TEXT NOT NULL,
  message_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('running','waiting','done','failed')),
  attempts INTEGER NOT NULL DEFAULT 1,
  -- When it started or ended; for waiting work, when to try again.
  at INTEGER NOT NULL,
  error TEXT,
  PRIMARY KEY (app_id, event, message_id)
);
CREATE INDEX app_work_state ON app_work(state, at);

-- An app going through mail that arrived before it was installed, newest
-- first. The cursor is the last message it finished.
CREATE TABLE app_past (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('running','done','stopped')),
  since INTEGER NOT NULL,
  cursor_at INTEGER NOT NULL,
  cursor_id TEXT NOT NULL,
  total INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0,
  acted INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  -- Set while a batch runs, or to when a paused run carries on.
  claimed_until INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX app_past_app ON app_past(app_id, created_at DESC);

-- The last day the owner was told this app ran out of AI calls.
ALTER TABLE apps ADD COLUMN limited_day TEXT;

-- Finds mail by the name on it, to notice a stranger using a known name.
CREATE INDEX messages_sender_name ON messages(lower(sender_name));
