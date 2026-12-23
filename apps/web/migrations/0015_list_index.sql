-- Lists show conversations by their newest message, or by when it came back
-- from snooze. This index is in that order and has what grouping and address
-- scopes need, so a list reads one page's worth of it, not the whole folder.
CREATE INDEX messages_listed ON messages(folder, coalesce(woke_at, created_at) DESC, thread_id, address);
