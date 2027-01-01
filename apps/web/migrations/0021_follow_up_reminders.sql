CREATE TABLE IF NOT EXISTS follow_up_reminders (
  thread_id TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  message_id TEXT NOT NULL,
  remind_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS follow_up_reminders_due
  ON follow_up_reminders(remind_at);
