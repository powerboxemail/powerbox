-- Enterprise team mailbox access, workspace settings, scoped sync, and per-address/member rules.

CREATE TABLE workspace_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);

ALTER TABLE addresses ADD COLUMN kind TEXT NOT NULL DEFAULT 'shared'
  CHECK (kind IN ('personal', 'shared'));

-- Rebuild address_members to support access levels, primary identity, audit attribution,
-- and wildcard grants ('*' for all workspace mail, '@domain' for domain / catch-all mail).
CREATE TABLE address_members_new (
  address TEXT NOT NULL COLLATE NOCASE,
  user_email TEXT NOT NULL COLLATE NOCASE,
  access TEXT NOT NULL DEFAULT 'full' CHECK (access IN ('full', 'read_only')),
  is_primary INTEGER NOT NULL DEFAULT 0,
  added_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (address, user_email)
);
INSERT INTO address_members_new(address, user_email, created_at)
  SELECT address, user_email, created_at FROM address_members;
DROP TABLE address_members;
ALTER TABLE address_members_new RENAME TO address_members;
CREATE INDEX address_members_user ON address_members(user_email);

-- Scoped delta sync log so native/CLI clients only see changes for their assigned mailboxes.
ALTER TABLE sync_log ADD COLUMN address TEXT;
ALTER TABLE sync_log ADD COLUMN owner TEXT;
CREATE INDEX sync_log_address_seq ON sync_log(address, seq);

-- Per-address blocked senders (in addition to workspace-wide blocked_senders managed by admins).
CREATE TABLE address_blocked_senders (
  address TEXT NOT NULL COLLATE NOCASE,
  pattern TEXT NOT NULL COLLATE NOCASE,
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (address, pattern)
);
CREATE INDEX address_blocked_senders_pattern ON address_blocked_senders(pattern);

-- Per-member trusted remote-image senders.
CREATE TABLE member_trusted_senders (
  user_email TEXT NOT NULL COLLATE NOCASE,
  sender TEXT NOT NULL COLLATE NOCASE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_email, sender)
);
