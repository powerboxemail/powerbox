use std::path::Path;

use rusqlite::{params, params_from_iter, types::Value as SqlValue, Connection, OptionalExtension};
use serde_json::Value;

use crate::auth::{new_uuid_v4, now_ms};
use crate::models::{
    ActInput, AddressInfo, ConversationSummary, DomainInfo, DraftSummary, Message, MetaSnapshot,
    OutboxItem, OutboxKind, SyncChange, SyncEntity, SyncOp,
};
use crate::PowerboxError;

const SCHEMA_V1: &str = r#"
CREATE TABLE IF NOT EXISTS sync_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    cursor INTEGER NOT NULL DEFAULT 0,
    actor_email TEXT NOT NULL DEFAULT '',
    storage_used INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO sync_state (id, cursor, actor_email, storage_used, updated_at)
VALUES (1, 0, '', 0, 0);

CREATE TABLE IF NOT EXISTS domains (
    name TEXT PRIMARY KEY,
    catch_all INTEGER NOT NULL DEFAULT 0,
    account TEXT NOT NULL DEFAULT 'home'
);

CREATE TABLE IF NOT EXISTS addresses (
    address TEXT PRIMARY KEY,
    display_name TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    active INTEGER NOT NULL DEFAULT 1,
    signature TEXT
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    address TEXT NOT NULL,
    folder TEXT NOT NULL,
    sender TEXT NOT NULL,
    sender_name TEXT,
    recipient TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    unread INTEGER NOT NULL DEFAULT 1,
    starred INTEGER NOT NULL DEFAULT 0,
    thread_id TEXT NOT NULL,
    reply_id TEXT,
    reply_to TEXT,
    internet_id TEXT,
    delivery TEXT NOT NULL DEFAULT '',
    attachments_json TEXT NOT NULL DEFAULT '[]',
    raw_bytes INTEGER NOT NULL DEFAULT 0,
    sent_by TEXT,
    prior_folder TEXT,
    snoozed_until INTEGER,
    woke_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_folder_time ON messages(folder, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_messages_address ON messages(address, folder, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    subject,
    body,
    sender,
    sender_name,
    recipient,
    address,
    content='messages',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, subject, body, sender, sender_name, recipient, address)
    VALUES (new.rowid, new.subject, new.body, new.sender, coalesce(new.sender_name, ''), new.recipient, new.address);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, subject, body, sender, sender_name, recipient, address)
    VALUES ('delete', old.rowid, old.subject, old.body, old.sender, coalesce(old.sender_name, ''), old.recipient, old.address);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF subject, body, sender, sender_name, recipient, address ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, subject, body, sender, sender_name, recipient, address)
    VALUES ('delete', old.rowid, old.subject, old.body, old.sender, coalesce(old.sender_name, ''), old.recipient, old.address);
    INSERT INTO messages_fts(rowid, subject, body, sender, sender_name, recipient, address)
    VALUES (new.rowid, new.subject, new.body, new.sender, coalesce(new.sender_name, ''), new.recipient, new.address);
END;

CREATE TABLE IF NOT EXISTS message_labels (
    message_id TEXT NOT NULL,
    label TEXT NOT NULL,
    PRIMARY KEY (message_id, label)
);
CREATE INDEX IF NOT EXISTS idx_message_labels_label ON message_labels(label, message_id);

CREATE TABLE IF NOT EXISTS muted_threads (
    thread_id TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS blocked_senders (
    pattern TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS thread_assignments (
    thread_id TEXT PRIMARY KEY,
    assignee_email TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_thread_assignments_email ON thread_assignments(lower(assignee_email));

CREATE TABLE IF NOT EXISTS drafts (
    id TEXT PRIMARY KEY,
    from_addr TEXT NOT NULL,
    to_addr TEXT NOT NULL,
    subject TEXT NOT NULL,
    snippet TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox(next_attempt_at ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS attachment_cache (
    cache_key TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    local_path TEXT NOT NULL,
    cached_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS client_prefs (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

#[derive(Debug, Clone, Default)]
pub struct ConversationQuery {
    pub folder: String,
    pub query: String,
    pub scope: Option<String>,
    pub actor_email: Option<String>,
    pub limit: usize,
    pub offset: usize,
}

impl ConversationQuery {
    pub fn folder(name: impl Into<String>) -> Self {
        Self {
            folder: name.into(),
            limit: 40,
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedAttachment {
    pub cache_key: String,
    pub content_type: String,
    pub size: i64,
    pub local_path: String,
    pub cached_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FolderCounts {
    pub inbox_unread: usize,
    pub starred: usize,
    pub snoozed: usize,
    pub drafts: usize,
    pub outbox: usize,
    pub quarantine: usize,
    pub trash: usize,
    pub by_address: std::collections::HashMap<String, usize>,
}

pub struct MailStore {
    conn: Connection,
}

impl MailStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, PowerboxError> {
        let conn = Connection::open(path)?;
        let store = Self { conn };
        store.init()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, PowerboxError> {
        let conn = Connection::open_in_memory()?;
        let store = Self { conn };
        store.init()?;
        Ok(store)
    }

    fn init(&self) -> Result<(), PowerboxError> {
        self.conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;
             PRAGMA cache_size = -16000;
             PRAGMA temp_store = MEMORY;",
        )?;
        let version: i64 = self
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version < 1 {
            self.conn.execute_batch(SCHEMA_V1)?;
            self.conn.execute_batch("PRAGMA user_version = 1;")?;
        }
        Ok(())
    }

    pub fn cursor(&self) -> Result<i64, PowerboxError> {
        Ok(self
            .conn
            .query_row("SELECT cursor FROM sync_state WHERE id = 1", [], |r| {
                r.get(0)
            })?)
    }

    pub fn set_cursor(&self, cursor: i64) -> Result<(), PowerboxError> {
        self.conn.execute(
            "UPDATE sync_state SET cursor = ?, updated_at = ? WHERE id = 1",
            params![cursor, now_ms()],
        )?;
        Ok(())
    }

    pub fn actor_email(&self) -> Result<String, PowerboxError> {
        Ok(self.conn.query_row(
            "SELECT actor_email FROM sync_state WHERE id = 1",
            [],
            |r| r.get(0),
        )?)
    }

    /// Clears mirrored server tables prior to a full re-bootstrap while keeping
    /// the local offline outbox and attachment cache intact.
    pub fn clear_synced_data(&mut self) -> Result<(), PowerboxError> {
        let tx = self.conn.transaction()?;
        tx.execute_batch(
            "DELETE FROM message_labels;
             DELETE FROM messages;
             DELETE FROM muted_threads;
             DELETE FROM blocked_senders;
             DELETE FROM thread_assignments;
             DELETE FROM drafts;
             DELETE FROM domains;
             DELETE FROM addresses;
             UPDATE sync_state SET cursor = 0, updated_at = 0 WHERE id = 1;",
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn apply_meta(&mut self, meta: &MetaSnapshot) -> Result<(), PowerboxError> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE sync_state SET actor_email = ?, storage_used = ?, updated_at = ? WHERE id = 1",
            params![meta.actor.email, meta.storage_used, now_ms()],
        )?;
        tx.execute("DELETE FROM domains", [])?;
        for d in &meta.domains {
            tx.execute(
                "INSERT INTO domains (name, catch_all, account) VALUES (?, ?, ?)",
                params![d.name, if d.catch_all { 1 } else { 0 }, d.account],
            )?;
        }
        tx.execute("DELETE FROM addresses", [])?;
        for a in &meta.addresses {
            tx.execute(
                "INSERT INTO addresses (address, display_name, source, active, signature) VALUES (?, ?, ?, ?, ?)",
                params![
                    a.address,
                    a.display_name,
                    a.source,
                    if a.active { 1 } else { 0 },
                    a.signature
                ],
            )?;
        }
        tx.execute("DELETE FROM muted_threads", [])?;
        for thread_id in &meta.muted_threads {
            tx.execute(
                "INSERT OR IGNORE INTO muted_threads (thread_id) VALUES (?)",
                params![thread_id],
            )?;
        }
        tx.execute("DELETE FROM blocked_senders", [])?;
        for pattern in &meta.blocked_senders {
            tx.execute(
                "INSERT OR IGNORE INTO blocked_senders (pattern) VALUES (?)",
                params![pattern],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_domains(&self) -> Result<Vec<DomainInfo>, PowerboxError> {
        let mut stmt = self
            .conn
            .prepare("SELECT name, catch_all, account FROM domains ORDER BY name")?;
        let rows = stmt.query_map([], |r| {
            Ok(DomainInfo {
                name: r.get(0)?,
                catch_all: r.get::<_, i64>(1)? != 0,
                account: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_addresses(&self) -> Result<Vec<AddressInfo>, PowerboxError> {
        let mut stmt = self.conn.prepare(
            "SELECT address, display_name, source, active, signature FROM addresses ORDER BY address",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AddressInfo {
                address: r.get(0)?,
                display_name: r.get(1)?,
                source: r.get(2)?,
                active: r.get::<_, i64>(3)? != 0,
                signature: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn upsert_messages(&mut self, messages: &[Message]) -> Result<(), PowerboxError> {
        if messages.is_empty() {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        for m in messages {
            let attachments_json = serde_json::to_string(&m.attachments)?;
            tx.execute(
                "INSERT INTO messages (
                    id, address, folder, sender, sender_name, recipient, subject, body,
                    created_at, unread, starred, thread_id, reply_id, reply_to, internet_id,
                    delivery, attachments_json, raw_bytes, sent_by, prior_folder, snoozed_until, woke_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                    address = excluded.address,
                    folder = excluded.folder,
                    sender = excluded.sender,
                    sender_name = excluded.sender_name,
                    recipient = excluded.recipient,
                    subject = excluded.subject,
                    body = excluded.body,
                    created_at = excluded.created_at,
                    unread = excluded.unread,
                    starred = excluded.starred,
                    thread_id = excluded.thread_id,
                    reply_id = excluded.reply_id,
                    reply_to = excluded.reply_to,
                    internet_id = excluded.internet_id,
                    delivery = excluded.delivery,
                    attachments_json = excluded.attachments_json,
                    raw_bytes = excluded.raw_bytes,
                    sent_by = excluded.sent_by,
                    prior_folder = excluded.prior_folder,
                    snoozed_until = excluded.snoozed_until,
                    woke_at = excluded.woke_at",
                params![
                    m.id,
                    m.address,
                    m.folder,
                    m.sender,
                    m.sender_name,
                    m.recipient,
                    m.subject,
                    m.body,
                    m.created_at,
                    if m.unread { 1 } else { 0 },
                    if m.starred { 1 } else { 0 },
                    m.thread_id,
                    m.reply_id,
                    m.reply_to,
                    m.internet_id,
                    m.delivery,
                    attachments_json,
                    m.raw_bytes,
                    m.sent_by,
                    m.prior_folder,
                    m.snoozed_until,
                    m.woke_at,
                ],
            )?;
            tx.execute(
                "DELETE FROM message_labels WHERE message_id = ?",
                params![m.id],
            )?;
            for label in &m.labels {
                tx.execute(
                    "INSERT OR IGNORE INTO message_labels (message_id, label) VALUES (?, ?)",
                    params![m.id, label],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn upsert_drafts(&mut self, drafts: &[DraftSummary]) -> Result<(), PowerboxError> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM drafts", [])?;
        for d in drafts {
            tx.execute(
                "INSERT INTO drafts (id, from_addr, to_addr, subject, snippet, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)",
                params![d.id, d.from, d.to, d.subject, d.snippet, d.updated_at],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_blocked_senders(&self) -> Result<Vec<String>, PowerboxError> {
        let mut stmt = self
            .conn
            .prepare("SELECT pattern FROM blocked_senders ORDER BY pattern")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn save_local_draft(
        &self,
        draft: &DraftSummary,
        full_json: &str,
    ) -> Result<(), PowerboxError> {
        self.conn.execute(
            "INSERT INTO drafts (id, from_addr, to_addr, subject, snippet, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
                from_addr = excluded.from_addr,
                to_addr = excluded.to_addr,
                subject = excluded.subject,
                snippet = excluded.snippet,
                updated_at = excluded.updated_at",
            params![
                draft.id,
                draft.from,
                draft.to,
                draft.subject,
                draft.snippet,
                draft.updated_at
            ],
        )?;
        self.set_pref(&format!("draft_full:{}", draft.id), full_json)?;
        Ok(())
    }

    pub fn get_local_draft_full(&self, id: &str) -> Result<Option<String>, PowerboxError> {
        self.get_pref(&format!("draft_full:{id}"))
    }

    pub fn delete_local_draft(&self, id: &str) -> Result<(), PowerboxError> {
        self.conn
            .execute("DELETE FROM drafts WHERE id = ?", params![id])?;
        self.conn.execute(
            "DELETE FROM client_prefs WHERE key = ?",
            params![format!("draft_full:{id}")],
        )?;
        Ok(())
    }

    pub fn list_drafts(&self) -> Result<Vec<DraftSummary>, PowerboxError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, from_addr, to_addr, subject, snippet, updated_at
             FROM drafts ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(DraftSummary {
                id: r.get(0)?,
                from: r.get(1)?,
                to: r.get(2)?,
                subject: r.get(3)?,
                snippet: r.get(4)?,
                updated_at: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Applies one server `SyncChange`. Returns `true` if fully applied locally,
    /// or `false` if the caller should refresh missing entities (e.g. a brand-new
    /// message whose body wasn't in the delta payload, or updated meta/drafts).
    pub fn apply_change(&mut self, change: &SyncChange) -> Result<bool, PowerboxError> {
        let payload = change.payload.as_ref().and_then(Value::as_object);
        match (change.entity, change.op) {
            (SyncEntity::Message, SyncOp::Delete) => {
                self.conn.execute(
                    "DELETE FROM message_labels WHERE message_id = ?",
                    params![change.id],
                )?;
                self.conn
                    .execute("DELETE FROM messages WHERE id = ?", params![change.id])?;
                Ok(true)
            }
            (SyncEntity::Message, SyncOp::Upsert) => {
                let exists: bool = self
                    .conn
                    .query_row(
                        "SELECT 1 FROM messages WHERE id = ?",
                        params![change.id],
                        |_| Ok(true),
                    )
                    .optional()?
                    .unwrap_or(false);
                if !exists {
                    // Brand-new message arriving on the server: caller pulls snapshot page.
                    return Ok(false);
                }
                if let Some(obj) = payload {
                    if let Some(folder) = obj.get("folder").and_then(Value::as_str) {
                        self.conn.execute(
                            "UPDATE messages SET folder = ? WHERE id = ?",
                            params![folder, change.id],
                        )?;
                    }
                    if let Some(unread) = obj.get("unread") {
                        let v = match unread {
                            Value::Bool(b) => i64::from(*b),
                            Value::Number(n) => i64::from(n.as_i64().unwrap_or(0) != 0),
                            _ => 0,
                        };
                        self.conn.execute(
                            "UPDATE messages SET unread = ? WHERE id = ?",
                            params![v, change.id],
                        )?;
                    }
                    if let Some(starred) = obj.get("starred") {
                        let v = match starred {
                            Value::Bool(b) => i64::from(*b),
                            Value::Number(n) => i64::from(n.as_i64().unwrap_or(0) != 0),
                            _ => 0,
                        };
                        self.conn.execute(
                            "UPDATE messages SET starred = ? WHERE id = ?",
                            params![v, change.id],
                        )?;
                    }
                    if let Some(prior) = obj.get("prior_folder") {
                        self.conn.execute(
                            "UPDATE messages SET prior_folder = ? WHERE id = ?",
                            params![prior.as_str(), change.id],
                        )?;
                    }
                    if let Some(snoozed) = obj.get("snoozed_until") {
                        self.conn.execute(
                            "UPDATE messages SET snoozed_until = ? WHERE id = ?",
                            params![snoozed.as_i64(), change.id],
                        )?;
                    }
                    if let Some(woke) = obj.get("woke_at") {
                        self.conn.execute(
                            "UPDATE messages SET woke_at = ? WHERE id = ?",
                            params![woke.as_i64(), change.id],
                        )?;
                    }
                    if let Some(delivery) = obj.get("delivery").and_then(Value::as_str) {
                        self.conn.execute(
                            "UPDATE messages SET delivery = ? WHERE id = ?",
                            params![delivery, change.id],
                        )?;
                    }
                    Ok(true)
                } else {
                    Ok(false)
                }
            }
            (SyncEntity::Label, SyncOp::Upsert) => {
                if let Some(label) = payload.and_then(|p| p.get("label")).and_then(Value::as_str) {
                    self.conn.execute(
                        "INSERT OR IGNORE INTO message_labels (message_id, label) VALUES (?, ?)",
                        params![change.id, label],
                    )?;
                }
                Ok(true)
            }
            (SyncEntity::Label, SyncOp::Delete) => {
                if let Some(label) = payload.and_then(|p| p.get("label")).and_then(Value::as_str) {
                    self.conn.execute(
                        "DELETE FROM message_labels WHERE message_id = ? AND label = ?",
                        params![change.id, label],
                    )?;
                }
                Ok(true)
            }
            (SyncEntity::Muted, SyncOp::Upsert) => {
                self.conn.execute(
                    "INSERT OR IGNORE INTO muted_threads (thread_id) VALUES (?)",
                    params![change.id],
                )?;
                Ok(true)
            }
            (SyncEntity::Muted, SyncOp::Delete) => {
                self.conn.execute(
                    "DELETE FROM muted_threads WHERE thread_id = ?",
                    params![change.id],
                )?;
                Ok(true)
            }
            (SyncEntity::Blocked, SyncOp::Upsert) => {
                self.conn.execute(
                    "INSERT OR IGNORE INTO blocked_senders (pattern) VALUES (?)",
                    params![change.id],
                )?;
                Ok(true)
            }
            (SyncEntity::Blocked, SyncOp::Delete) => {
                self.conn.execute(
                    "DELETE FROM blocked_senders WHERE pattern = ?",
                    params![change.id],
                )?;
                Ok(true)
            }
            (SyncEntity::Assignment, SyncOp::Upsert) => {
                if let Some(assignee) = payload
                    .and_then(|p| p.get("assignee"))
                    .and_then(Value::as_str)
                {
                    self.conn.execute(
                        "INSERT INTO thread_assignments (thread_id, assignee_email, updated_at)
                         VALUES (?, ?, ?)
                         ON CONFLICT(thread_id) DO UPDATE SET
                            assignee_email = excluded.assignee_email,
                            updated_at = excluded.updated_at",
                        params![change.id, assignee.to_lowercase(), change.at],
                    )?;
                }
                Ok(true)
            }
            (SyncEntity::Assignment, SyncOp::Delete) => {
                self.conn.execute(
                    "DELETE FROM thread_assignments WHERE thread_id = ?",
                    params![change.id],
                )?;
                Ok(true)
            }
            (SyncEntity::Draft, SyncOp::Delete) => {
                self.conn
                    .execute("DELETE FROM drafts WHERE id = ?", params![change.id])?;
                Ok(true)
            }
            (SyncEntity::Draft, SyncOp::Upsert)
            | (SyncEntity::Address, _)
            | (SyncEntity::Domain, _) => Ok(false),
        }
    }

    /// Applies an action optimistically to local SQLite so native UI reflects
    /// mutations immediately even while offline.
    pub fn apply_optimistic_action(
        &mut self,
        input: &ActInput,
        actor_email: &str,
    ) -> Result<usize, PowerboxError> {
        let tx = self.conn.transaction()?;
        let mut changed = 0usize;
        let by_thread = input.threads.is_some();
        let keys: Vec<String> = input
            .threads
            .clone()
            .or_else(|| input.ids.clone())
            .unwrap_or_default();

        let col = if by_thread { "thread_id" } else { "id" };
        match input.action.as_str() {
            "read" | "unread" => {
                let v = if input.action == "unread" { 1 } else { 0 };
                for k in &keys {
                    changed += tx.execute(
                        &format!("UPDATE messages SET unread = ? WHERE {col} = ? AND folder <> 'outbox'"),
                        params![v, k],
                    )?;
                }
            }
            "star" | "unstar" => {
                let v = if input.action == "star" { 1 } else { 0 };
                for k in &keys {
                    changed += tx.execute(
                        &format!("UPDATE messages SET starred = ? WHERE {col} = ? AND folder <> 'outbox'"),
                        params![v, k],
                    )?;
                }
            }
            "archive" => {
                for k in &keys {
                    changed += tx.execute(
                        &format!(
                            "UPDATE messages SET folder = 'archive', snoozed_until = NULL, prior_folder = NULL
                             WHERE {col} = ? AND folder IN ('inbox', 'snoozed')"
                        ),
                        params![k],
                    )?;
                }
            }
            "inbox" | "unsnooze" => {
                for k in &keys {
                    changed += tx.execute(
                        &format!(
                            "UPDATE messages SET folder = 'inbox', snoozed_until = NULL, prior_folder = NULL
                             WHERE {col} = ? AND folder IN ('archive', 'snoozed')"
                        ),
                        params![k],
                    )?;
                }
            }
            "trash" => {
                for k in &keys {
                    changed += tx.execute(
                        &format!(
                            "UPDATE messages SET prior_folder = CASE WHEN folder = 'snoozed' THEN 'inbox' ELSE folder END,
                             folder = 'trash', snoozed_until = NULL
                             WHERE {col} = ? AND folder NOT IN ('trash', 'outbox')"
                        ),
                        params![k],
                    )?;
                }
            }
            "restore" => {
                for k in &keys {
                    changed += tx.execute(
                        &format!(
                            "UPDATE messages SET folder = coalesce(prior_folder, 'inbox'), prior_folder = NULL
                             WHERE {col} = ? AND folder = 'trash'"
                        ),
                        params![k],
                    )?;
                }
            }
            "delete" => {
                for k in &keys {
                    changed += tx.execute(
                        &format!(
                            "DELETE FROM messages WHERE {col} = ? AND folder IN ('trash', 'quarantine')"
                        ),
                        params![k],
                    )?;
                }
            }
            "snooze" => {
                if let Some(until) = input.until {
                    for k in &keys {
                        changed += tx.execute(
                            &format!(
                                "UPDATE messages SET prior_folder = CASE WHEN folder = 'snoozed' THEN prior_folder ELSE folder END,
                                 folder = 'snoozed', snoozed_until = ?
                                 WHERE {col} = ? AND folder IN ('inbox', 'archive', 'snoozed')"
                            ),
                            params![until, k],
                        )?;
                    }
                }
            }
            "mute" => {
                for k in &keys {
                    changed += tx.execute(
                        "INSERT OR IGNORE INTO muted_threads (thread_id) VALUES (?)",
                        params![k],
                    )?;
                    tx.execute(
                        "UPDATE messages SET folder = 'archive' WHERE thread_id = ? AND folder = 'inbox'",
                        params![k],
                    )?;
                }
            }
            "unmute" => {
                for k in &keys {
                    changed += tx.execute(
                        "DELETE FROM muted_threads WHERE thread_id = ?",
                        params![k],
                    )?;
                }
            }
            "assign" => {
                if let Some(assignee) = input.assignee.as_deref() {
                    let clean = assignee.trim().to_lowercase();
                    let ts = now_ms();
                    for k in &keys {
                        changed += tx.execute(
                            "INSERT INTO thread_assignments (thread_id, assignee_email, updated_at)
                             VALUES (?, ?, ?)
                             ON CONFLICT(thread_id) DO UPDATE SET
                                assignee_email = excluded.assignee_email,
                                updated_at = excluded.updated_at",
                            params![k, clean, ts],
                        )?;
                    }
                }
            }
            "unassign" => {
                for k in &keys {
                    changed += tx.execute(
                        "DELETE FROM thread_assignments WHERE thread_id = ?",
                        params![k],
                    )?;
                }
            }
            "label" => {
                if let Some(label) = input.label.as_deref() {
                    for k in &keys {
                        changed += tx.execute(
                            &format!(
                                "INSERT OR IGNORE INTO message_labels (message_id, label)
                                 SELECT id, ? FROM messages WHERE {col} = ? AND folder <> 'outbox'"
                            ),
                            params![label, k],
                        )?;
                    }
                }
            }
            "unlabel" => {
                if let Some(label) = input.label.as_deref() {
                    for k in &keys {
                        changed += tx.execute(
                            &format!(
                                "DELETE FROM message_labels WHERE label = ?
                                 AND message_id IN (SELECT id FROM messages WHERE {col} = ?)"
                            ),
                            params![label, k],
                        )?;
                    }
                }
            }
            "spam" => {
                for k in &keys {
                    changed += tx.execute(
                        &format!(
                            "UPDATE messages SET prior_folder = folder, folder = 'quarantine', snoozed_until = NULL
                             WHERE {col} = ? AND folder NOT IN ('quarantine', 'outbox')"
                        ),
                        params![k],
                    )?;
                    tx.execute(
                        &format!(
                            "INSERT OR IGNORE INTO message_labels (message_id, label)
                             SELECT id, 'spam' FROM messages WHERE {col} = ?"
                        ),
                        params![k],
                    )?;
                }
            }
            "notSpam" => {
                for k in &keys {
                    changed += tx.execute(
                        &format!(
                            "UPDATE messages SET folder = 'inbox', prior_folder = NULL
                             WHERE {col} = ? AND folder = 'quarantine'"
                        ),
                        params![k],
                    )?;
                    tx.execute(
                        &format!(
                            "DELETE FROM message_labels WHERE label = 'spam'
                             AND message_id IN (SELECT id FROM messages WHERE {col} = ?)"
                        ),
                        params![k],
                    )?;
                }
            }
            "block" => {
                if let Some(pattern) = input.pattern.as_deref() {
                    let clean = pattern.trim().to_ascii_lowercase();
                    if !clean.is_empty() {
                        changed += tx.execute(
                            "INSERT OR IGNORE INTO blocked_senders (pattern) VALUES (?)",
                            params![clean],
                        )?;
                        if input.existing.unwrap_or(true) {
                            let sql = if clean.starts_with('@') {
                                "UPDATE messages SET prior_folder = folder, folder = 'trash', unread = 0
                                 WHERE lower(sender) LIKE ? AND folder NOT IN ('trash', 'outbox')"
                            } else {
                                "UPDATE messages SET prior_folder = folder, folder = 'trash', unread = 0
                                 WHERE lower(sender) = ? AND folder NOT IN ('trash', 'outbox')"
                            };
                            let arg = if clean.starts_with('@') {
                                format!("%{clean}")
                            } else {
                                clean
                            };
                            changed += tx.execute(sql, params![arg])?;
                        }
                    }
                }
            }
            "unblock" => {
                if let Some(pattern) = input.pattern.as_deref() {
                    let clean = pattern.trim().to_ascii_lowercase();
                    changed += tx.execute(
                        "DELETE FROM blocked_senders WHERE pattern = ?",
                        params![clean],
                    )?;
                }
            }
            _ => {
                let _ = actor_email;
            }
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn get_thread(
        &self,
        thread_id: &str,
        include_trash: bool,
    ) -> Result<Vec<Message>, PowerboxError> {
        let folder_clause = if include_trash {
            "folder = 'trash'"
        } else {
            "folder <> 'trash'"
        };
        let sql = format!(
            "SELECT id, address, folder, sender, sender_name, recipient, subject, body,
                    created_at, unread, starred, thread_id, reply_id, reply_to, internet_id,
                    delivery, attachments_json, raw_bytes, sent_by, prior_folder, snoozed_until, woke_at
             FROM messages
             WHERE thread_id = ? AND {folder_clause}
             ORDER BY created_at ASC, id ASC"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params![thread_id], |r| {
            let id: String = r.get(0)?;
            let attachments_json: String = r.get(16)?;
            let attachments: Vec<String> =
                serde_json::from_str(&attachments_json).unwrap_or_default();
            Ok(Message {
                id,
                address: r.get(1)?,
                folder: r.get(2)?,
                sender: r.get(3)?,
                sender_name: r.get(4)?,
                recipient: r.get(5)?,
                subject: r.get(6)?,
                body: r.get(7)?,
                created_at: r.get(8)?,
                unread: r.get::<_, i64>(9)? != 0,
                starred: r.get::<_, i64>(10)? != 0,
                thread_id: r.get(11)?,
                reply_id: r.get(12)?,
                reply_to: r.get(13)?,
                internet_id: r.get(14)?,
                delivery: r.get(15)?,
                attachments,
                raw_bytes: r.get(17)?,
                sent_by: r.get(18)?,
                prior_folder: r.get(19)?,
                snoozed_until: r.get(20)?,
                woke_at: r.get(21)?,
                labels: Vec::new(),
            })
        })?;
        let mut messages = rows.collect::<Result<Vec<_>, _>>()?;
        for m in &mut messages {
            m.labels = self.labels_for_message(&m.id)?;
        }
        Ok(messages)
    }

    pub fn list_conversations(
        &self,
        q: &ConversationQuery,
    ) -> Result<Vec<ConversationSummary>, PowerboxError> {
        let parsed = parse_search_query(&q.query);
        let actor = q
            .actor_email
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.actor_email().unwrap_or_default());

        let mut where_parts: Vec<String> = Vec::new();
        let mut bind: Vec<SqlValue> = Vec::new();

        let effective_folder = if parsed.in_all {
            "all"
        } else if q.folder.is_empty() {
            "inbox"
        } else {
            q.folder.as_str()
        };

        match effective_folder {
            "all" => where_parts.push("m.folder NOT IN ('trash', 'quarantine')".into()),
            "starred" => {
                where_parts.push("m.starred = 1 AND m.folder NOT IN ('trash', 'quarantine')".into())
            }
            folder => {
                where_parts.push("m.folder = ?".into());
                bind.push(SqlValue::Text(folder.to_string()));
            }
        }

        if let Some(scope) = q.scope.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(domain) = scope.strip_prefix('@') {
                where_parts.push("lower(m.address) LIKE ?".into());
                bind.push(SqlValue::Text(format!("%@{}", domain.to_lowercase())));
            } else {
                where_parts.push("lower(m.address) = ?".into());
                bind.push(SqlValue::Text(scope.to_lowercase()));
            }
        }

        for from in &parsed.from {
            where_parts.push("(lower(m.sender) LIKE ? OR lower(coalesce(m.sender_name,'')) LIKE ?)".into());
            let pat = format!("%{}%", from.to_lowercase());
            bind.push(SqlValue::Text(pat.clone()));
            bind.push(SqlValue::Text(pat));
        }
        for to in &parsed.to {
            where_parts.push("(lower(m.recipient) LIKE ? OR lower(m.address) LIKE ?)".into());
            let pat = format!("%{}%", to.to_lowercase());
            bind.push(SqlValue::Text(pat.clone()));
            bind.push(SqlValue::Text(pat));
        }
        for subj in &parsed.subject {
            where_parts.push("lower(m.subject) LIKE ?".into());
            bind.push(SqlValue::Text(format!("%{}%", subj.to_lowercase())));
        }
        for label in &parsed.labels {
            where_parts.push(
                "EXISTS (SELECT 1 FROM message_labels ml WHERE ml.message_id = m.id AND lower(ml.label) = ?)".into(),
            );
            bind.push(SqlValue::Text(label.to_lowercase()));
        }
        if let Some(unread) = parsed.unread {
            where_parts.push("m.unread = ?".into());
            bind.push(SqlValue::Integer(if unread { 1 } else { 0 }));
        }
        if let Some(starred) = parsed.starred {
            where_parts.push("m.starred = ?".into());
            bind.push(SqlValue::Integer(if starred { 1 } else { 0 }));
        }
        if let Some(muted) = parsed.muted {
            if muted {
                where_parts.push(
                    "EXISTS (SELECT 1 FROM muted_threads mt WHERE mt.thread_id = m.thread_id)".into(),
                );
            } else {
                where_parts.push(
                    "NOT EXISTS (SELECT 1 FROM muted_threads mt WHERE mt.thread_id = m.thread_id)".into(),
                );
            }
        }
        if parsed.has_attachment {
            where_parts.push("m.attachments_json <> '[]' AND m.attachments_json <> ''".into());
        }
        if let Some(assigned) = parsed.assigned.as_deref() {
            match assigned {
                "unassigned" => {
                    where_parts.push(
                        "NOT EXISTS (SELECT 1 FROM thread_assignments ta WHERE ta.thread_id = m.thread_id)".into(),
                    );
                }
                "me" => {
                    where_parts.push(
                        "EXISTS (SELECT 1 FROM thread_assignments ta WHERE ta.thread_id = m.thread_id AND lower(ta.assignee_email) = ?)".into(),
                    );
                    bind.push(SqlValue::Text(actor.to_lowercase()));
                }
                email => {
                    where_parts.push(
                        "EXISTS (SELECT 1 FROM thread_assignments ta WHERE ta.thread_id = m.thread_id AND lower(ta.assignee_email) = ?)".into(),
                    );
                    bind.push(SqlValue::Text(email.to_lowercase()));
                }
            }
        }
        if let Some(fts) = parsed.fts_expr() {
            where_parts.push(
                "m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)".into(),
            );
            bind.push(SqlValue::Text(fts));
        }
        for excluded in &parsed.excluded {
            where_parts.push(
                "m.rowid NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)".into(),
            );
            bind.push(SqlValue::Text(quote_fts_term(excluded)));
        }

        let where_sql = if where_parts.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", where_parts.join(" AND "))
        };
        let limit = if q.limit == 0 { 40 } else { q.limit.min(500) } as i64;
        let offset = q.offset as i64;
        bind.push(SqlValue::Integer(limit));
        bind.push(SqlValue::Integer(offset));

        let sql = format!(
            "WITH matched AS (
                SELECT m.*,
                       ROW_NUMBER() OVER (PARTITION BY m.thread_id ORDER BY coalesce(m.woke_at, m.created_at) DESC, m.id DESC) AS rn,
                       COUNT(*) OVER (PARTITION BY m.thread_id) AS msg_count,
                       MAX(m.unread) OVER (PARTITION BY m.thread_id) AS any_unread,
                       MAX(m.starred) OVER (PARTITION BY m.thread_id) AS any_starred
                FROM messages m
                {where_sql}
             )
             SELECT matched.thread_id, matched.id, matched.address, matched.folder,
                    matched.sender, matched.sender_name, matched.recipient, matched.subject,
                    matched.body, matched.created_at, matched.any_unread, matched.any_starred,
                    EXISTS (SELECT 1 FROM muted_threads mt WHERE mt.thread_id = matched.thread_id) AS is_muted,
                    matched.msg_count,
                    matched.attachments_json,
                    (SELECT ta.assignee_email FROM thread_assignments ta WHERE ta.thread_id = matched.thread_id) AS assignee
             FROM matched
             WHERE matched.rn = 1
             ORDER BY coalesce(matched.woke_at, matched.created_at) DESC, matched.id DESC
             LIMIT ? OFFSET ?"
        );

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(bind), |r| {
            let body: String = r.get(8)?;
            let snippet: String = body.split_whitespace().collect::<Vec<_>>().join(" ");
            let snippet = snippet.chars().take(160).collect();
            let attachments_json: String = r.get(14)?;
            let attachments: Vec<String> =
                serde_json::from_str(&attachments_json).unwrap_or_default();
            Ok(ConversationSummary {
                thread_id: r.get(0)?,
                latest_id: r.get(1)?,
                address: r.get(2)?,
                folder: r.get(3)?,
                sender: r.get(4)?,
                sender_name: r.get(5)?,
                recipient: r.get(6)?,
                subject: r.get(7)?,
                snippet,
                created_at: r.get(9)?,
                unread: r.get::<_, i64>(10)? != 0,
                starred: r.get::<_, i64>(11)? != 0,
                muted: r.get::<_, i64>(12)? != 0,
                message_count: r.get(13)?,
                attachment_count: attachments.len() as i64,
                assignee: r.get(15)?,
                labels: Vec::new(),
            })
        })?;
        let mut list = rows.collect::<Result<Vec<_>, _>>()?;
        for item in &mut list {
            item.labels = self.labels_for_thread(&item.thread_id)?;
        }
        Ok(list)
    }

    fn labels_for_message(&self, message_id: &str) -> Result<Vec<String>, PowerboxError> {
        let mut stmt = self
            .conn
            .prepare("SELECT label FROM message_labels WHERE message_id = ? ORDER BY label")?;
        let rows = stmt.query_map(params![message_id], |r| r.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    fn labels_for_thread(&self, thread_id: &str) -> Result<Vec<String>, PowerboxError> {
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT ml.label
             FROM message_labels ml
             JOIN messages m ON m.id = ml.message_id
             WHERE m.thread_id = ?
             ORDER BY ml.label",
        )?;
        let rows = stmt.query_map(params![thread_id], |r| r.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn enqueue_outbox(
        &self,
        kind: OutboxKind,
        payload_json: String,
    ) -> Result<OutboxItem, PowerboxError> {
        let id = new_uuid_v4();
        let idempotency_key = new_uuid_v4();
        let created_at = now_ms();
        let kind_str = outbox_kind_to_str(&kind);
        self.conn.execute(
            "INSERT INTO outbox (id, idempotency_key, kind, payload_json, attempts, last_error, created_at, next_attempt_at)
             VALUES (?, ?, ?, ?, 0, NULL, ?, ?)",
            params![id, idempotency_key, kind_str, payload_json, created_at, created_at],
        )?;
        Ok(OutboxItem {
            id,
            idempotency_key,
            kind,
            payload_json,
            attempts: 0,
            last_error: None,
            created_at,
            next_attempt_at: created_at,
        })
    }

    pub fn due_outbox(
        &self,
        now: i64,
        limit: usize,
    ) -> Result<Vec<OutboxItem>, PowerboxError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, idempotency_key, kind, payload_json, attempts, last_error, created_at, next_attempt_at
             FROM outbox
             WHERE next_attempt_at <= ?
             ORDER BY created_at ASC, id ASC
             LIMIT ?",
        )?;
        let rows = stmt.query_map(params![now, limit as i64], |r| {
            let kind_str: String = r.get(2)?;
            Ok(OutboxItem {
                id: r.get(0)?,
                idempotency_key: r.get(1)?,
                kind: outbox_kind_from_str(&kind_str),
                payload_json: r.get(3)?,
                attempts: r.get(4)?,
                last_error: r.get(5)?,
                created_at: r.get(6)?,
                next_attempt_at: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_outbox_items(&self) -> Result<Vec<OutboxItem>, PowerboxError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, idempotency_key, kind, payload_json, attempts, last_error, created_at, next_attempt_at
             FROM outbox
             ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let kind_str: String = r.get(2)?;
            Ok(OutboxItem {
                id: r.get(0)?,
                idempotency_key: r.get(1)?,
                kind: outbox_kind_from_str(&kind_str),
                payload_json: r.get(3)?,
                attempts: r.get(4)?,
                last_error: r.get(5)?,
                created_at: r.get(6)?,
                next_attempt_at: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn outbox_len(&self) -> Result<usize, PowerboxError> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))?;
        Ok(count as usize)
    }

    pub fn folder_counts(&self) -> Result<FolderCounts, PowerboxError> {
        let (inbox_unread, starred, snoozed, drafts, outbox, quarantine, trash): (
            i64,
            i64,
            i64,
            i64,
            i64,
            i64,
            i64,
        ) = self.conn.query_row(
            "SELECT
                (SELECT COUNT(DISTINCT thread_id) FROM messages WHERE folder = 'inbox' AND unread = 1),
                (SELECT COUNT(DISTINCT thread_id) FROM messages WHERE starred = 1 AND folder NOT IN ('trash', 'quarantine')),
                (SELECT COUNT(DISTINCT thread_id) FROM messages WHERE folder = 'snoozed'),
                (SELECT COUNT(*) FROM drafts),
                (SELECT COUNT(*) FROM outbox),
                (SELECT COUNT(DISTINCT thread_id) FROM messages WHERE folder = 'quarantine'),
                (SELECT COUNT(DISTINCT thread_id) FROM messages WHERE folder = 'trash')",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )?;
        let mut by_address = std::collections::HashMap::new();
        let mut stmt = self.conn.prepare(
            "SELECT lower(address), COUNT(DISTINCT thread_id)
             FROM messages
             WHERE folder = 'inbox' AND unread = 1
             GROUP BY lower(address)",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
        for row in rows {
            let (addr, n) = row?;
            by_address.insert(addr, n as usize);
        }
        Ok(FolderCounts {
            inbox_unread: inbox_unread as usize,
            starred: starred as usize,
            snoozed: snoozed as usize,
            drafts: drafts as usize,
            outbox: outbox as usize,
            quarantine: quarantine as usize,
            trash: trash as usize,
            by_address,
        })
    }

    pub fn complete_outbox(&self, id: &str) -> Result<(), PowerboxError> {
        self.conn
            .execute("DELETE FROM outbox WHERE id = ?", params![id])?;
        Ok(())
    }

    pub fn fail_outbox(
        &self,
        id: &str,
        error: &str,
        next_attempt_at: i64,
    ) -> Result<(), PowerboxError> {
        self.conn.execute(
            "UPDATE outbox SET attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ?",
            params![error, next_attempt_at, id],
        )?;
        Ok(())
    }

    pub fn put_cached_attachment(&self, item: &CachedAttachment) -> Result<(), PowerboxError> {
        self.conn.execute(
            "INSERT INTO attachment_cache (cache_key, content_type, size, local_path, cached_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(cache_key) DO UPDATE SET
                content_type = excluded.content_type,
                size = excluded.size,
                local_path = excluded.local_path,
                cached_at = excluded.cached_at",
            params![
                item.cache_key,
                item.content_type,
                item.size,
                item.local_path,
                item.cached_at
            ],
        )?;
        Ok(())
    }

    pub fn get_pref(&self, key: &str) -> Result<Option<String>, PowerboxError> {
        Ok(self
            .conn
            .query_row(
                "SELECT value FROM client_prefs WHERE key = ?",
                params![key],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn set_pref(&self, key: &str, value: &str) -> Result<(), PowerboxError> {
        self.conn.execute(
            "INSERT INTO client_prefs (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn get_cached_attachment(
        &self,
        cache_key: &str,
    ) -> Result<Option<CachedAttachment>, PowerboxError> {
        Ok(self
            .conn
            .query_row(
                "SELECT cache_key, content_type, size, local_path, cached_at
                 FROM attachment_cache WHERE cache_key = ?",
                params![cache_key],
                |r| {
                    Ok(CachedAttachment {
                        cache_key: r.get(0)?,
                        content_type: r.get(1)?,
                        size: r.get(2)?,
                        local_path: r.get(3)?,
                        cached_at: r.get(4)?,
                    })
                },
            )
            .optional()?)
    }
}

fn outbox_kind_to_str(kind: &OutboxKind) -> &'static str {
    match kind {
        OutboxKind::Action => "action",
        OutboxKind::SendDraft => "send_draft",
        OutboxKind::SaveDraft => "save_draft",
        OutboxKind::DeleteDraft => "delete_draft",
        OutboxKind::ComposeAndSend => "compose_and_send",
    }
}

fn outbox_kind_from_str(s: &str) -> OutboxKind {
    match s {
        "send_draft" => OutboxKind::SendDraft,
        "save_draft" => OutboxKind::SaveDraft,
        "delete_draft" => OutboxKind::DeleteDraft,
        "compose_and_send" => OutboxKind::ComposeAndSend,
        _ => OutboxKind::Action,
    }
}

#[derive(Default)]
struct ParsedSearch {
    terms: Vec<String>,
    excluded: Vec<String>,
    from: Vec<String>,
    to: Vec<String>,
    subject: Vec<String>,
    labels: Vec<String>,
    unread: Option<bool>,
    starred: Option<bool>,
    muted: Option<bool>,
    has_attachment: bool,
    assigned: Option<String>,
    in_all: bool,
}

impl ParsedSearch {
    fn fts_expr(&self) -> Option<String> {
        if self.terms.is_empty() {
            return None;
        }
        Some(
            self.terms
                .iter()
                .map(|t| quote_fts_term(t))
                .collect::<Vec<_>>()
                .join(" AND "),
        )
    }
}

fn quote_fts_term(term: &str) -> String {
    let clean = term.replace('"', "\"\"");
    if term.contains(' ') {
        format!("\"{clean}\"")
    } else {
        format!("\"{clean}\"*")
    }
}

fn tokenize_query(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for ch in input.chars() {
        match ch {
            '"' => in_quotes = !in_quotes,
            c if c.is_whitespace() && !in_quotes => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn parse_search_query(query: &str) -> ParsedSearch {
    let mut out = ParsedSearch::default();
    for raw in tokenize_query(query) {
        if let Some((op, val)) = raw.split_once(':') {
            if val.is_empty() {
                continue;
            }
            match op.to_ascii_lowercase().as_str() {
                "from" => out.from.push(val.to_string()),
                "to" => out.to.push(val.to_string()),
                "subject" => out.subject.push(val.to_string()),
                "label" => out.labels.push(val.to_string()),
                "assigned" => out.assigned = Some(val.to_ascii_lowercase()),
                "has" if val.eq_ignore_ascii_case("attachment") => out.has_attachment = true,
                "in" if val.eq_ignore_ascii_case("all") => out.in_all = true,
                "is" => match val.to_ascii_lowercase().as_str() {
                    "unread" => out.unread = Some(true),
                    "read" => out.unread = Some(false),
                    "starred" => out.starred = Some(true),
                    "muted" => out.muted = Some(true),
                    _ => {}
                },
                _ => out.terms.push(raw),
            }
        } else if let Some(rest) = raw.strip_prefix('-') {
            if !rest.is_empty() {
                out.excluded.push(rest.to_string());
            }
        } else {
            out.terms.push(raw);
        }
    }
    out
}
