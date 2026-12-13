use std::sync::{Arc, Mutex};

use powerbox_core::auth::{build_authorize_url, new_uuid_v4, PkcePair};
use powerbox_core::client::PowerboxClient;
use powerbox_core::models::{
    ActInput, ComposePayload, ConversationSummary, DomainInfo, Message, OutboxKind, PushPlatform,
    TokenBundle,
};
use powerbox_core::store::{ConversationQuery, FolderCounts, MailStore};
use powerbox_core::sync::SyncEngine;
use tokio::runtime::Runtime;

uniffi::setup_scaffolding!();

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum MobileError {
    #[error("Storage error: {msg}")]
    Storage { msg: String },
    #[error("Network/API error: {msg}")]
    Network { msg: String },
    #[error("Invalid input: {msg}")]
    InvalidInput { msg: String },
}

impl From<powerbox_core::PowerboxError> for MobileError {
    fn from(err: powerbox_core::PowerboxError) -> Self {
        match err {
            powerbox_core::PowerboxError::Sqlite(e) => Self::Storage { msg: e.to_string() },
            other => Self::Network {
                msg: other.to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiPkceRequest {
    pub authorize_url: String,
    pub code_verifier: String,
    pub state: String,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiTokens {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: i64,
    pub expires_at: i64,
    pub device_id: String,
    pub scope: String,
}

impl From<TokenBundle> for FfiTokens {
    fn from(t: TokenBundle) -> Self {
        Self {
            access_token: t.access_token,
            refresh_token: t.refresh_token,
            expires_in: t.expires_in,
            expires_at: t.expires_at,
            device_id: t.device_id,
            scope: t.scope,
        }
    }
}

impl From<FfiTokens> for TokenBundle {
    fn from(t: FfiTokens) -> Self {
        Self {
            token_type: "Bearer".into(),
            access_token: t.access_token,
            refresh_token: t.refresh_token,
            expires_in: t.expires_in,
            expires_at: t.expires_at,
            device_id: t.device_id,
            scope: t.scope,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiConversation {
    pub thread_id: String,
    pub latest_id: String,
    pub address: String,
    pub folder: String,
    pub sender: String,
    pub sender_name: Option<String>,
    pub recipient: String,
    pub subject: String,
    pub snippet: String,
    pub created_at: i64,
    pub unread: bool,
    pub starred: bool,
    pub muted: bool,
    pub message_count: i64,
    pub attachment_count: i64,
    pub assignee: Option<String>,
    pub labels: Vec<String>,
}

impl From<ConversationSummary> for FfiConversation {
    fn from(c: ConversationSummary) -> Self {
        Self {
            thread_id: c.thread_id,
            latest_id: c.latest_id,
            address: c.address,
            folder: c.folder,
            sender: c.sender,
            sender_name: c.sender_name,
            recipient: c.recipient,
            subject: c.subject,
            snippet: c.snippet,
            created_at: c.created_at,
            unread: c.unread,
            starred: c.starred,
            muted: c.muted,
            message_count: c.message_count,
            attachment_count: c.attachment_count,
            assignee: c.assignee,
            labels: c.labels,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiMessage {
    pub id: String,
    pub thread_id: String,
    pub address: String,
    pub folder: String,
    pub sender: String,
    pub sender_name: Option<String>,
    pub recipient: String,
    pub subject: String,
    pub body: String,
    pub created_at: i64,
    pub unread: bool,
    pub starred: bool,
    pub sent_by: Option<String>,
    pub attachments: Vec<String>,
    pub labels: Vec<String>,
}

impl From<Message> for FfiMessage {
    fn from(m: Message) -> Self {
        Self {
            id: m.id,
            thread_id: m.thread_id,
            address: m.address,
            folder: m.folder,
            sender: m.sender,
            sender_name: m.sender_name,
            recipient: m.recipient,
            subject: m.subject,
            body: m.body,
            created_at: m.created_at,
            unread: m.unread,
            starred: m.starred,
            sent_by: m.sent_by,
            attachments: m.attachments,
            labels: m.labels,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiDomain {
    pub name: String,
    pub catch_all: bool,
}

impl From<DomainInfo> for FfiDomain {
    fn from(d: DomainInfo) -> Self {
        Self {
            name: d.name,
            catch_all: d.catch_all,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiFolderCounts {
    pub inbox_unread: u64,
    pub drafts: u64,
    pub snoozed: u64,
    pub outbox: u64,
}

impl From<FolderCounts> for FfiFolderCounts {
    fn from(c: FolderCounts) -> Self {
        Self {
            inbox_unread: c.inbox_unread as u64,
            drafts: c.drafts as u64,
            snoozed: c.snoozed as u64,
            outbox: c.outbox as u64,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiSyncReport {
    pub cursor: i64,
    pub changes_applied: u64,
    pub outbox_succeeded: u64,
    pub outbox_failed: u64,
}

#[derive(Debug, Clone, Copy, uniffi::Enum)]
pub enum FfiPushPlatform {
    Apns,
    Fcm,
}

impl From<FfiPushPlatform> for PushPlatform {
    fn from(p: FfiPushPlatform) -> Self {
        match p {
            FfiPushPlatform::Apns => PushPlatform::Apns,
            FfiPushPlatform::Fcm => PushPlatform::Fcm,
        }
    }
}

#[uniffi::export]
pub fn start_pkce_authorize(
    server_url: String,
    client_id: String,
    redirect_uri: String,
    device_name: String,
) -> Result<FfiPkceRequest, MobileError> {
    let client = PowerboxClient::new(&server_url, client_id.clone())?;
    let pkce = PkcePair::generate();
    let state = new_uuid_v4();
    let url = build_authorize_url(
        client.base_url().as_str(),
        &client_id,
        &device_name,
        &redirect_uri,
        &pkce.challenge,
        &state,
    )?;
    Ok(FfiPkceRequest {
        authorize_url: url.to_string(),
        code_verifier: pkce.verifier,
        state,
    })
}

#[derive(uniffi::Object)]
pub struct PowerboxMobileCore {
    store: Arc<Mutex<MailStore>>,
    engine: Mutex<Option<Arc<SyncEngine>>>,
    rt: Runtime,
}

#[uniffi::export]
impl PowerboxMobileCore {
    #[uniffi::constructor]
    pub fn open(db_path: String) -> Result<Arc<Self>, MobileError> {
        let store = MailStore::open(db_path)?;
        let rt = Runtime::new().map_err(|e| MobileError::Storage { msg: e.to_string() })?;
        Ok(Arc::new(Self {
            store: Arc::new(Mutex::new(store)),
            engine: Mutex::new(None),
            rt,
        }))
    }

    #[uniffi::constructor]
    pub fn open_in_memory() -> Result<Arc<Self>, MobileError> {
        let store = MailStore::open_in_memory()?;
        let rt = Runtime::new().map_err(|e| MobileError::Storage { msg: e.to_string() })?;
        Ok(Arc::new(Self {
            store: Arc::new(Mutex::new(store)),
            engine: Mutex::new(None),
            rt,
        }))
    }

    pub fn exchange_code(
        &self,
        server_url: String,
        client_id: String,
        code: String,
        redirect_uri: String,
        code_verifier: String,
    ) -> Result<FfiTokens, MobileError> {
        let client = PowerboxClient::new(&server_url, client_id)?;
        let bundle = self
            .rt
            .block_on(client.exchange_code(&code, &redirect_uri, &code_verifier))?;
        let engine = Arc::new(SyncEngine::new(self.store.clone(), client));
        *self.engine.lock().expect("engine lock") = Some(engine);
        Ok(bundle.into())
    }

    pub fn configure_session(
        &self,
        server_url: String,
        client_id: String,
        tokens: FfiTokens,
    ) -> Result<(), MobileError> {
        let client = PowerboxClient::new(&server_url, client_id)?.with_tokens(tokens.into());
        let engine = Arc::new(SyncEngine::new(self.store.clone(), client));
        *self.engine.lock().expect("engine lock") = Some(engine);
        Ok(())
    }

    pub fn sync_now(&self) -> Result<FfiSyncReport, MobileError> {
        let engine = self
            .engine
            .lock()
            .expect("engine lock")
            .clone()
            .ok_or_else(|| MobileError::InvalidInput {
                msg: "Session not configured".into(),
            })?;
        let (flush, sync) = self.rt.block_on(async move {
            let flush = engine.flush_outbox().await?;
            let sync = engine.sync_once().await?;
            Ok::<_, powerbox_core::PowerboxError>((flush, sync))
        })?;
        Ok(FfiSyncReport {
            cursor: sync.cursor,
            changes_applied: sync.changes_applied as u64,
            outbox_succeeded: flush.succeeded as u64,
            outbox_failed: flush.failed as u64,
        })
    }

    pub fn register_push_token(
        &self,
        platform: FfiPushPlatform,
        device_token: String,
    ) -> Result<String, MobileError> {
        let engine = self
            .engine
            .lock()
            .expect("engine lock")
            .clone()
            .ok_or_else(|| MobileError::InvalidInput {
                msg: "Session not configured".into(),
            })?;
        let id = self
            .rt
            .block_on(engine.client().register_push(platform.into(), &device_token, None))?;
        Ok(id)
    }

    pub fn list_conversations(
        &self,
        folder: String,
        query: String,
        scope: Option<String>,
        limit: u32,
        offset: u32,
    ) -> Result<Vec<FfiConversation>, MobileError> {
        let store = self.store.lock().expect("store lock");
        let actor_email = store.actor_email().ok();
        let rows = store.list_conversations(&ConversationQuery {
            folder,
            query,
            scope,
            actor_email,
            limit: limit as usize,
            offset: offset as usize,
        })?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    pub fn get_thread(
        &self,
        thread_id: String,
        include_trash: bool,
    ) -> Result<Vec<FfiMessage>, MobileError> {
        let store = self.store.lock().expect("store lock");
        Ok(store
            .get_thread(&thread_id, include_trash)?
            .into_iter()
            .map(Into::into)
            .collect())
    }

    pub fn list_domains(&self) -> Result<Vec<FfiDomain>, MobileError> {
        let store = self.store.lock().expect("store lock");
        Ok(store.list_domains()?.into_iter().map(Into::into).collect())
    }

    pub fn folder_counts(&self) -> Result<FfiFolderCounts, MobileError> {
        let store = self.store.lock().expect("store lock");
        Ok(store.folder_counts()?.into())
    }

    pub fn queue_thread_action(
        &self,
        action: String,
        thread_id: String,
        assignee: Option<String>,
        until_ms: Option<i64>,
        label: Option<String>,
    ) -> Result<(), MobileError> {
        let input = ActInput {
            action,
            threads: Some(vec![thread_id]),
            ids: None,
            until: until_ms,
            label,
            pattern: None,
            existing: None,
            assignee,
        };
        if let Some(engine) = self.engine.lock().expect("engine lock").clone() {
            engine.queue_action(input)?;
        } else {
            let mut store = self.store.lock().expect("store lock");
            let actor = store.actor_email().unwrap_or_default();
            store.apply_optimistic_action(&input, &actor)?;
            let payload = serde_json::to_string(&input)
                .map_err(|e| MobileError::InvalidInput { msg: e.to_string() })?;
            store.enqueue_outbox(OutboxKind::Action, payload)?;
        }
        Ok(())
    }

    pub fn queue_send(
        &self,
        from: String,
        to: String,
        subject: String,
        body: String,
        reply_to_message: Option<String>,
    ) -> Result<(), MobileError> {
        let payload = ComposePayload {
            from,
            to,
            cc: String::new(),
            bcc: String::new(),
            subject,
            body,
            parent: reply_to_message,
            mode: Some("reply".into()),
        };
        if let Some(engine) = self.engine.lock().expect("engine lock").clone() {
            engine.queue_compose_and_send(&payload)?;
        } else {
            let store = self.store.lock().expect("store lock");
            let raw = serde_json::to_string(&payload)
                .map_err(|e| MobileError::InvalidInput { msg: e.to_string() })?;
            store.enqueue_outbox(OutboxKind::ComposeAndSend, raw)?;
        }
        Ok(())
    }

    pub fn set_pref(&self, key: String, value: String) -> Result<(), MobileError> {
        self.store.lock().expect("store lock").set_pref(&key, &value)?;
        Ok(())
    }

    pub fn get_pref(&self, key: String) -> Result<Option<String>, MobileError> {
        Ok(self.store.lock().expect("store lock").get_pref(&key)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mobile_uniffi_bridge_pkce_prefs_and_offline_queue() {
        let pkce = start_pkce_authorize(
            "https://app.powerbox.email".into(),
            "powerbox-ios".into(),
            "powerbox://auth/callback".into(),
            "iPhone 16 Pro".into(),
        )
        .unwrap();
        assert!(pkce.authorize_url.starts_with("https://app.powerbox.email/authorize?"));
        assert!(!pkce.code_verifier.is_empty());

        // Reject insecure http:// for non-loopback servers.
        assert!(start_pkce_authorize(
            "http://app.powerbox.email".into(),
            "powerbox-ios".into(),
            "powerbox://auth/callback".into(),
            "iPhone".into(),
        )
        .is_err());

        let core = PowerboxMobileCore::open_in_memory().unwrap();
        core.set_pref("ui.theme".into(), "cobalt".into()).unwrap();
        assert_eq!(core.get_pref("ui.theme".into()).unwrap(), Some("cobalt".into()));

        core.queue_send(
            "alex@acme.dev".into(),
            "maya@northstar.co".into(),
            "Mobile test".into(),
            "Sent offline from Swift/Kotlin UniFFI bridge".into(),
            None,
        )
        .unwrap();
        let counts = core.folder_counts().unwrap();
        assert_eq!(counts.outbox, 1);
    }
}
