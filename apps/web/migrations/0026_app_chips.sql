-- The short label an app puts on a message in the message list, like an amount
-- and when it's due. One for each app and message.
CREATE TABLE message_chips (
  message_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  text TEXT NOT NULL,
  tone TEXT,
  created_at INTEGER NOT NULL,
  -- Some only matter for a while, like a sign-in code.
  expires_at INTEGER,
  PRIMARY KEY (message_id, app_id)
);
CREATE INDEX message_chips_app ON message_chips(app_id);

CREATE TRIGGER message_chips_delete AFTER DELETE ON messages BEGIN
  DELETE FROM message_chips WHERE message_id = old.id;
END;

-- Finds the draft an app wrote for a message, to say so in the list.
CREATE INDEX app_drafts_for ON app_drafts(message_id);
