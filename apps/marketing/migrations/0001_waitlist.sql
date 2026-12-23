-- One row per address. Emails are stored trimmed and lowercased, and the
-- NOCASE primary key also refuses a second copy that differs only in case.
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
