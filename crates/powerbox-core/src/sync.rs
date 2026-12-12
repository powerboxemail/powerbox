use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::auth::now_ms;
use crate::client::PowerboxClient;
use crate::models::{ActInput, ComposePayload, OutboxItem, OutboxKind, SyncEntity};
use crate::store::MailStore;
use crate::PowerboxError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootstrapReport {
    pub cursor: i64,
    pub messages_synced: usize,
    pub drafts_synced: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncReport {
    pub cursor: i64,
    pub changes_applied: usize,
    pub did_reset: bool,
    pub refreshed_messages: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlushReport {
    pub succeeded: usize,
    pub failed: usize,
}

pub struct SyncEngine {
    store: Arc<Mutex<MailStore>>,
    client: PowerboxClient,
}

impl SyncEngine {
    pub fn new(store: Arc<Mutex<MailStore>>, client: PowerboxClient) -> Self {
        Self { store, client }
    }

    pub fn store(&self) -> &Arc<Mutex<MailStore>> {
        &self.store
    }

    pub fn client(&self) -> &PowerboxClient {
        &self.client
    }

    /// Performs a full paginated snapshot sync from `/api/v1/meta`,
    /// `/api/v1/drafts`, and `/api/v1/messages`, preserving any offline outbox items.
    pub async fn bootstrap(&self) -> Result<BootstrapReport, PowerboxError> {
        let meta = self.client.meta().await?;
        let drafts = self.client.drafts().await?;
        let mut cursor = meta.cursor.max(drafts.cursor);

        let mut all_messages = Vec::new();
        let mut before: Option<i64> = None;
        let mut after_id: Option<String> = None;
        loop {
            let page = self
                .client
                .messages(None, before, after_id.as_deref(), 200)
                .await?;
            cursor = cursor.max(page.cursor);
            if let Some(last) = page.items.last() {
                before = Some(last.created_at);
                after_id = Some(last.id.clone());
            }
            all_messages.extend(page.items);
            if !page.has_more {
                break;
            }
        }

        let messages_synced = all_messages.len();
        let drafts_synced = drafts.items.len();

        let mut store = self.store.lock().expect("store lock");
        store.clear_synced_data()?;
        store.apply_meta(&meta)?;
        store.upsert_messages(&all_messages)?;
        store.upsert_drafts(&drafts.items)?;
        store.set_cursor(cursor)?;

        Ok(BootstrapReport {
            cursor,
            messages_synced,
            drafts_synced,
        })
    }

    /// Pulls incremental changes strictly after the stored cursor. If the server
    /// reports `reset: true` (pruned history), falls back cleanly to `bootstrap()`.
    pub async fn sync_once(&self) -> Result<SyncReport, PowerboxError> {
        let mut cursor = {
            let store = self.store.lock().expect("store lock");
            store.cursor()?
        };
        let mut changes_applied = 0usize;
        let mut need_messages_refresh = false;
        let mut need_drafts_refresh = false;
        let mut need_meta_refresh = false;

        loop {
            let delta = self.client.sync(cursor, 500).await?;
            if delta.reset {
                let report = self.bootstrap().await?;
                return Ok(SyncReport {
                    cursor: report.cursor,
                    changes_applied: report.messages_synced,
                    did_reset: true,
                    refreshed_messages: report.messages_synced,
                });
            }

            {
                let mut store = self.store.lock().expect("store lock");
                for change in &delta.changes {
                    let applied = store.apply_change(change)?;
                    changes_applied += 1;
                    if !applied {
                        match change.entity {
                            SyncEntity::Message => need_messages_refresh = true,
                            SyncEntity::Draft => need_drafts_refresh = true,
                            SyncEntity::Address | SyncEntity::Domain => need_meta_refresh = true,
                            _ => {}
                        }
                    }
                }
                store.set_cursor(delta.cursor)?;
            }

            cursor = delta.cursor;
            if !delta.has_more {
                break;
            }
        }

        let mut refreshed_messages = 0usize;
        if need_messages_refresh {
            let page = self.client.messages(None, None, None, 100).await?;
            refreshed_messages = page.items.len();
            let mut store = self.store.lock().expect("store lock");
            store.upsert_messages(&page.items)?;
            if page.cursor > cursor {
                cursor = page.cursor;
                store.set_cursor(cursor)?;
            }
        }
        if need_drafts_refresh {
            let drafts = self.client.drafts().await?;
            let mut store = self.store.lock().expect("store lock");
            store.upsert_drafts(&drafts.items)?;
        }
        if need_meta_refresh {
            let meta = self.client.meta().await?;
            let mut store = self.store.lock().expect("store lock");
            store.apply_meta(&meta)?;
        }

        Ok(SyncReport {
            cursor,
            changes_applied,
            did_reset: false,
            refreshed_messages,
        })
    }

    /// Applies an action optimistically in local SQLite and enqueues an
    /// idempotent mutation for server delivery.
    pub fn queue_action(&self, input: ActInput) -> Result<OutboxItem, PowerboxError> {
        let mut store = self.store.lock().expect("store lock");
        let actor = store.actor_email()?;
        store.apply_optimistic_action(&input, &actor)?;
        let payload = serde_json::to_string(&input)?;
        store.enqueue_outbox(OutboxKind::Action, payload)
    }

    /// Queues an idempotent draft send for delivery once online.
    pub fn queue_send_draft(&self, draft_id: &str) -> Result<OutboxItem, PowerboxError> {
        let store = self.store.lock().expect("store lock");
        let payload = json!({ "id": draft_id }).to_string();
        store.enqueue_outbox(OutboxKind::SendDraft, payload)
    }

    /// Queues a draft save or delete operation in the offline outbox.
    pub fn queue_draft_op(
        &self,
        kind: OutboxKind,
        payload: Value,
    ) -> Result<OutboxItem, PowerboxError> {
        let store = self.store.lock().expect("store lock");
        store.enqueue_outbox(kind, payload.to_string())
    }

    /// Queues a new message or reply to be created as a server draft, saved, and
    /// sent via `/api/v1/send` with an idempotency key.
    pub fn queue_compose_and_send(
        &self,
        payload: &ComposePayload,
    ) -> Result<OutboxItem, PowerboxError> {
        let store = self.store.lock().expect("store lock");
        let serialized = serde_json::to_string(payload)?;
        store.enqueue_outbox(OutboxKind::ComposeAndSend, serialized)
    }

    /// Flushes all due outbox items in FIFO order, sending each item's durable
    /// `Idempotency-Key` so retries never duplicate mutations or outbound mail.
    pub async fn flush_outbox(&self) -> Result<FlushReport, PowerboxError> {
        let due = {
            let store = self.store.lock().expect("store lock");
            store.due_outbox(now_ms(), 50)?
        };
        let mut succeeded = 0usize;
        let mut failed = 0usize;

        for item in due {
            let res: Result<(), PowerboxError> = match item.kind {
                OutboxKind::Action => {
                    let input: ActInput = serde_json::from_str(&item.payload_json)?;
                    self.client.act(&input, &item.idempotency_key).await?;
                    Ok(())
                }
                OutboxKind::SendDraft => {
                    let val: Value = serde_json::from_str(&item.payload_json)?;
                    let id = val.get("id").and_then(Value::as_str).unwrap_or_default();
                    self.client.send_draft(id, &item.idempotency_key).await?;
                    Ok(())
                }
                OutboxKind::SaveDraft | OutboxKind::DeleteDraft => {
                    let val: Value = serde_json::from_str(&item.payload_json)?;
                    self.client.draft_op(&val, &item.idempotency_key).await?;
                    Ok(())
                }
                OutboxKind::ComposeAndSend => {
                    let payload: ComposePayload = serde_json::from_str(&item.payload_json)?;
                    let new_key = format!("{}:new", item.idempotency_key);
                    let mut new_req = json!({
                        "op": "new",
                        "from": payload.from,
                        "to": payload.to,
                        "subject": payload.subject,
                    });
                    if let Some(parent) = &payload.parent {
                        new_req["parent"] = json!(parent);
                    }
                    if let Some(mode) = &payload.mode {
                        new_req["mode"] = json!(mode);
                    }
                    let created = self.client.draft_op(&new_req, &new_key).await?;
                    let draft = created
                        .get("draft")
                        .ok_or_else(|| PowerboxError::Protocol("missing draft in response".into()))?;
                    let draft_id = draft
                        .get("id")
                        .and_then(Value::as_str)
                        .ok_or_else(|| PowerboxError::Protocol("missing draft.id".into()))?;
                    let version = draft
                        .get("version")
                        .and_then(Value::as_i64)
                        .unwrap_or(1);

                    let html = plain_text_to_html(&payload.body);
                    let save_key = format!("{}:save", item.idempotency_key);
                    let mut save_req = json!({
                        "op": "save",
                        "id": draft_id,
                        "from": payload.from,
                        "to": payload.to,
                        "cc": payload.cc,
                        "bcc": payload.bcc,
                        "subject": payload.subject,
                        "html": html,
                        "version": version,
                    });
                    if let Some(parent) = &payload.parent {
                        save_req["parent"] = json!(parent);
                    }
                    self.client.draft_op(&save_req, &save_key).await?;
                    self.client
                        .send_draft(draft_id, &item.idempotency_key)
                        .await?;
                    Ok(())
                }
            };

            let store = self.store.lock().expect("store lock");
            match res {
                Ok(()) => {
                    store.complete_outbox(&item.id)?;
                    succeeded += 1;
                }
                Err(err) => {
                    let backoff_ms =
                        (1_000i64 << item.attempts.clamp(0, 8) as u32).min(300_000);
                    store.fail_outbox(&item.id, &err.to_string(), now_ms() + backoff_ms)?;
                    failed += 1;
                }
            }
        }

        Ok(FlushReport { succeeded, failed })
    }
}

fn plain_text_to_html(body: &str) -> String {
    let escaped = body
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;");
    escaped
        .split("\n\n")
        .map(|para| format!("<p>{}</p>", para.replace('\n', "<br>")))
        .collect::<Vec<_>>()
        .join("")
}
