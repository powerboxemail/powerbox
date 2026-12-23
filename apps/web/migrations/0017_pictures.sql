-- Profile pictures people chose, for the workspace's addresses and for the
-- accounts that sign in to it. The image itself is in R2 at pictures/<id>, and
-- a new picture gets a new id, so browsers never show an old one.
CREATE TABLE pictures (
  email TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  type TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
