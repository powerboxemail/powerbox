-- Small Team v1: thread assignments and optional per-address access control.

CREATE TABLE thread_assignments (
  thread_id TEXT PRIMARY KEY,
  assignee_email TEXT NOT NULL COLLATE NOCASE,
  assigned_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX thread_assignments_assignee
  ON thread_assignments(assignee_email, updated_at DESC);

CREATE TABLE address_members (
  address TEXT NOT NULL REFERENCES addresses(address) ON DELETE CASCADE,
  user_email TEXT NOT NULL COLLATE NOCASE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (address, user_email)
);
CREATE INDEX address_members_user ON address_members(user_email);
