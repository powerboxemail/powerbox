use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use powerbox_core::auth::now_ms;
use powerbox_core::live::LiveEvent;
use powerbox_core::models::{
    ActInput, Actor, AddressInfo, ComposePayload, ConversationSummary, DomainInfo, DraftSummary,
    Message, MetaSnapshot, OutboxKind, PresenceActor, PresenceState,
};
use powerbox_core::store::{ConversationQuery, MailStore};
use powerbox_core::sync::SyncEngine;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderTab {
    Inbox,
    Starred,
    Snoozed,
    Sent,
    Drafts,
    Archive,
    Trash,
}

impl FolderTab {
    pub const ALL: [FolderTab; 7] = [
        FolderTab::Inbox,
        FolderTab::Starred,
        FolderTab::Snoozed,
        FolderTab::Sent,
        FolderTab::Drafts,
        FolderTab::Archive,
        FolderTab::Trash,
    ];

    pub fn key(self) -> &'static str {
        match self {
            FolderTab::Inbox => "inbox",
            FolderTab::Starred => "starred",
            FolderTab::Snoozed => "snoozed",
            FolderTab::Sent => "sent",
            FolderTab::Drafts => "drafts",
            FolderTab::Archive => "archive",
            FolderTab::Trash => "trash",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            FolderTab::Inbox => "Inbox",
            FolderTab::Starred => "Starred",
            FolderTab::Snoozed => "Snoozed",
            FolderTab::Sent => "Sent",
            FolderTab::Drafts => "Drafts",
            FolderTab::Archive => "Archive",
            FolderTab::Trash => "Trash",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssignFilter {
    All,
    Mine,
    Unassigned,
}

impl AssignFilter {
    pub fn label(self) -> &'static str {
        match self {
            AssignFilter::All => "All",
            AssignFilter::Mine => "Assigned to me",
            AssignFilter::Unassigned => "Unassigned",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComposeState {
    pub from: String,
    pub to: String,
    pub subject: String,
    pub body: String,
    pub reply_to_thread: Option<String>,
    pub reply_to_message: Option<String>,
}

pub struct DesktopState {
    pub store: Arc<Mutex<MailStore>>,
    pub engine: Option<Arc<SyncEngine>>,
    pub connected_server: Option<String>,
    pub folder: FolderTab,
    pub scope: Option<String>,
    pub assign_filter: AssignFilter,
    pub search_query: String,
    pub domains: Vec<DomainInfo>,
    pub addresses: Vec<AddressInfo>,
    pub actor_email: String,
    pub conversations: Vec<ConversationSummary>,
    pub drafts: Vec<DraftSummary>,
    pub selected_index: usize,
    pub selected_thread: Vec<Message>,
    pub presence: HashMap<String, Vec<PresenceActor>>,
    pub compose: Option<ComposeState>,
    pub status: String,
    pub outbox_pending: usize,
    pub last_query_us: u128,
}

impl DesktopState {
    pub fn new(store: Arc<Mutex<MailStore>>, engine: Option<Arc<SyncEngine>>) -> Self {
        let mut state = Self {
            store,
            engine,
            connected_server: None,
            folder: FolderTab::Inbox,
            scope: None,
            assign_filter: AssignFilter::All,
            search_query: String::new(),
            domains: Vec::new(),
            addresses: Vec::new(),
            actor_email: String::new(),
            conversations: Vec::new(),
            drafts: Vec::new(),
            selected_index: 0,
            selected_thread: Vec::new(),
            presence: HashMap::new(),
            compose: None,
            status: "Ready".into(),
            outbox_pending: 0,
            last_query_us: 0,
        };
        state.refresh_from_store();
        state
    }

    /// Seeds a local sample workspace when the SQLite mirror is empty and no
    /// remote server credentials are configured yet, so first launch is instant.
    pub fn seed_demo_if_empty(&mut self) {
        let is_empty = {
            let s = self.store.lock().expect("store lock");
            s.list_domains().map(|d| d.is_empty()).unwrap_or(true)
                && s.list_conversations(&ConversationQuery {
                    folder: "all".into(),
                    ..ConversationQuery::folder("all")
                })
                .map(|c| c.is_empty())
                .unwrap_or(true)
        };
        if !is_empty {
            return;
        }
        let now = now_ms();
        let meta = MetaSnapshot {
            cursor: 3,
            actor: Actor {
                email: "alex@acme.dev".into(),
                admin: true,
                send: true,
                id: Some("u-demo".into()),
                name: Some("Alex Chen".into()),
                addresses: None,
            },
            storage_used: 48_120,
            domains: vec![
                DomainInfo {
                    name: "acme.dev".into(),
                    catch_all: true,
                    account: "home".into(),
                },
                DomainInfo {
                    name: "sideproject.io".into(),
                    catch_all: false,
                    account: "home".into(),
                },
            ],
            addresses: vec![
                AddressInfo {
                    address: "alex@acme.dev".into(),
                    display_name: Some("Alex Chen".into()),
                    source: "manual".into(),
                    active: true,
                    signature: None,
                },
                AddressInfo {
                    address: "support@acme.dev".into(),
                    display_name: Some("Acme Support".into()),
                    source: "manual".into(),
                    active: true,
                    signature: None,
                },
                AddressInfo {
                    address: "hello@sideproject.io".into(),
                    display_name: Some("Side Project".into()),
                    source: "manual".into(),
                    active: true,
                    signature: None,
                },
            ],
            muted_threads: vec![],
            blocked_senders: vec![],
        };
        let messages = vec![
            Message {
                id: "demo-m1".into(),
                address: "support@acme.dev".into(),
                folder: "inbox".into(),
                sender: "maya@stripe-partner.example".into(),
                sender_name: Some("Maya Lin".into()),
                recipient: "support@acme.dev".into(),
                subject: "Upgrading to Powerbox Cloud Team (5 seats)".into(),
                body: "Hi team,\n\nWe moved all four of our startup domains over from Google Workspace this morning. MX and DKIM verified in under two minutes and search feels instant.\n\nCan we enable catch-all on billing@acme.dev too?".into(),
                created_at: now - 12 * 60_000,
                unread: true,
                starred: true,
                thread_id: "demo-t1".into(),
                reply_id: None,
                reply_to: None,
                internet_id: Some("<demo-m1@example>".into()),
                delivery: "received".into(),
                attachments: vec!["migration-checklist.pdf".into()],
                raw_bytes: 14_200,
                sent_by: None,
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["customers".into()],
            },
            Message {
                id: "demo-m2".into(),
                address: "support@acme.dev".into(),
                folder: "sent".into(),
                sender: "support@acme.dev".into(),
                sender_name: Some("Acme Support".into()),
                recipient: "maya@stripe-partner.example".into(),
                subject: "Re: Upgrading to Powerbox Cloud Team (5 seats)".into(),
                body: "Done! Catch-all is live on your Solo and Team domains — any address you hand out works right away.".into(),
                created_at: now - 5 * 60_000,
                unread: false,
                starred: false,
                thread_id: "demo-t1".into(),
                reply_id: Some("demo-m1".into()),
                reply_to: None,
                internet_id: Some("<demo-m2@acme.dev>".into()),
                delivery: "accepted".into(),
                attachments: vec![],
                raw_bytes: 2_100,
                sent_by: Some("priya@acme.dev".into()),
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["customers".into()],
            },
            Message {
                id: "demo-m3".into(),
                address: "hello@sideproject.io".into(),
                folder: "inbox".into(),
                sender: "notifications@github.com".into(),
                sender_name: Some("GitHub".into()),
                recipient: "hello@sideproject.io".into(),
                subject: "[powerbox] Native macOS GPUI benchmarks look wild".into(),
                body: "Cold start under 180ms, local SQLite + FTS5 search in <1ms, and ~40MB RSS vs 400MB+ for Electron clients.".into(),
                created_at: now - 55 * 60_000,
                unread: true,
                starred: false,
                thread_id: "demo-t2".into(),
                reply_id: None,
                reply_to: None,
                internet_id: Some("<demo-m3@github.com>".into()),
                delivery: "received".into(),
                attachments: vec![],
                raw_bytes: 3_400,
                sent_by: None,
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["github".into()],
            },
        ];

        {
            let mut s = self.store.lock().expect("store lock");
            let _ = s.apply_meta(&meta);
            let _ = s.upsert_messages(&messages);
            let _ = s.apply_optimistic_action(
                &ActInput {
                    action: "assign".into(),
                    threads: Some(vec!["demo-t1".into()]),
                    ids: None,
                    until: None,
                    label: None,
                    pattern: None,
                    existing: None,
                    assignee: Some("alex@acme.dev".into()),
                },
                "alex@acme.dev",
            );
        }
        self.presence.insert(
            "demo-t1".into(),
            vec![PresenceActor {
                email: "priya@acme.dev".into(),
                name: Some("Priya".into()),
                state: PresenceState::Viewing,
            }],
        );
        self.status = "Local preview (set POWERBOX_URL + POWERBOX_ACCESS_TOKEN to sync)".into();
        self.refresh_from_store();
    }

    pub fn effective_query(&self) -> String {
        let base = self.search_query.trim();
        match self.assign_filter {
            AssignFilter::All => base.to_string(),
            AssignFilter::Mine => {
                if base.is_empty() {
                    "assigned:me".into()
                } else {
                    format!("{base} assigned:me")
                }
            }
            AssignFilter::Unassigned => {
                if base.is_empty() {
                    "assigned:unassigned".into()
                } else {
                    format!("{base} assigned:unassigned")
                }
            }
        }
    }

    pub fn refresh_from_store(&mut self) {
        let start = Instant::now();
        let store = self.store.lock().expect("store lock");
        self.domains = store.list_domains().unwrap_or_default();
        self.addresses = store.list_addresses().unwrap_or_default();
        self.actor_email = store.actor_email().unwrap_or_default();
        self.outbox_pending = store.outbox_len().unwrap_or(0);
        self.drafts = store.list_drafts().unwrap_or_default();

        let prev_thread_id = self
            .conversations
            .get(self.selected_index)
            .map(|c| c.thread_id.clone());

        if self.folder == FolderTab::Drafts {
            self.conversations.clear();
            self.selected_thread.clear();
            self.selected_index = 0;
            self.last_query_us = start.elapsed().as_micros();
            return;
        }

        let query = ConversationQuery {
            folder: self.folder.key().into(),
            query: self.effective_query(),
            scope: self.scope.clone(),
            actor_email: Some(self.actor_email.clone()),
            limit: 100,
            offset: 0,
        };
        self.conversations = store.list_conversations(&query).unwrap_or_default();

        if let Some(prev_id) = prev_thread_id {
            if let Some(idx) = self
                .conversations
                .iter()
                .position(|c| c.thread_id == prev_id)
            {
                self.selected_index = idx;
            } else if self.selected_index >= self.conversations.len() {
                self.selected_index = self.conversations.len().saturating_sub(1);
            }
        } else if self.selected_index >= self.conversations.len() {
            self.selected_index = self.conversations.len().saturating_sub(1);
        }

        self.selected_thread = self
            .conversations
            .get(self.selected_index)
            .map(|c| {
                store
                    .get_thread(&c.thread_id, self.folder == FolderTab::Trash)
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        self.last_query_us = start.elapsed().as_micros();
    }

    pub fn selected_conversation(&self) -> Option<&ConversationSummary> {
        self.conversations.get(self.selected_index)
    }

    pub fn select_index(&mut self, index: usize) {
        if index < self.conversations.len() {
            self.selected_index = index;
            let store = self.store.lock().expect("store lock");
            if let Some(conv) = self.conversations.get(index) {
                self.selected_thread = store
                    .get_thread(&conv.thread_id, self.folder == FolderTab::Trash)
                    .unwrap_or_default();
            }
        }
    }

    pub fn select_next(&mut self) {
        if !self.conversations.is_empty() {
            let next = (self.selected_index + 1).min(self.conversations.len() - 1);
            self.select_index(next);
        }
    }

    pub fn select_prev(&mut self) {
        if !self.conversations.is_empty() {
            self.select_index(self.selected_index.saturating_sub(1));
        }
    }

    pub fn set_folder(&mut self, folder: FolderTab) {
        self.folder = folder;
        self.selected_index = 0;
        self.refresh_from_store();
    }

    pub fn set_scope(&mut self, scope: Option<String>) {
        self.scope = scope;
        self.selected_index = 0;
        self.refresh_from_store();
    }

    pub fn set_assign_filter(&mut self, filter: AssignFilter) {
        self.assign_filter = filter;
        self.selected_index = 0;
        self.refresh_from_store();
    }

    pub fn set_search_query(&mut self, query: String) {
        self.search_query = query;
        self.selected_index = 0;
        self.refresh_from_store();
    }

    pub fn run_selected_action(&mut self, action: &str, assignee: Option<String>) -> bool {
        let Some(conv) = self.selected_conversation().cloned() else {
            return false;
        };
        let input = ActInput {
            action: action.to_string(),
            threads: Some(vec![conv.thread_id.clone()]),
            ids: None,
            until: None,
            label: None,
            pattern: None,
            existing: None,
            assignee,
        };
        if let Some(engine) = &self.engine {
            match engine.queue_action(input) {
                Ok(_) => {
                    self.status = format!("Queued {action}");
                }
                Err(err) => {
                    self.status = format!("Action failed: {err}");
                    return false;
                }
            }
        } else {
            let mut store = self.store.lock().expect("store lock");
            let actor = self.actor_email.clone();
            let _ = store.apply_optimistic_action(&input, &actor);
            if self.connected_server.is_some()
                && let Ok(payload) = serde_json::to_string(&input)
            {
                let _ = store.enqueue_outbox(OutboxKind::Action, payload);
                self.status = format!("Queued {action}");
            } else {
                self.status = format!("Applied {action}");
            }
        }
        self.refresh_from_store();
        true
    }

    pub fn toggle_star(&mut self) -> bool {
        let starred = self
            .selected_conversation()
            .map(|c| c.starred)
            .unwrap_or(false);
        self.run_selected_action(if starred { "unstar" } else { "star" }, None)
    }

    pub fn toggle_unread(&mut self) -> bool {
        let unread = self
            .selected_conversation()
            .map(|c| c.unread)
            .unwrap_or(false);
        self.run_selected_action(if unread { "read" } else { "unread" }, None)
    }

    pub fn assign_to_me(&mut self) -> bool {
        if self.actor_email.is_empty() {
            return false;
        }
        let me = self.actor_email.clone();
        self.run_selected_action("assign", Some(me))
    }

    pub fn unassign_selected(&mut self) -> bool {
        self.run_selected_action("unassign", None)
    }

    pub fn open_compose(&mut self) {
        let default_from = self
            .addresses
            .first()
            .map(|a| a.address.clone())
            .unwrap_or_else(|| self.actor_email.clone());
        self.compose = Some(ComposeState {
            from: default_from,
            to: String::new(),
            subject: String::new(),
            body: String::new(),
            reply_to_thread: None,
            reply_to_message: None,
        });
    }

    pub fn open_reply(&mut self) {
        let Some(conv) = self.selected_conversation().cloned() else {
            return;
        };
        let parent_id = self
            .selected_thread
            .iter()
            .rev()
            .find(|m| m.folder != "outbox")
            .map(|m| m.id.clone())
            .or_else(|| Some(conv.latest_id.clone()));
        let subject = if conv.subject.to_ascii_lowercase().starts_with("re:") {
            conv.subject.clone()
        } else {
            format!("Re: {}", conv.subject)
        };
        self.compose = Some(ComposeState {
            from: conv.address.clone(),
            to: conv.sender.clone(),
            subject,
            body: String::new(),
            reply_to_thread: Some(conv.thread_id),
            reply_to_message: parent_id,
        });
    }

    pub fn queue_compose_send(&mut self) -> bool {
        let Some(draft) = self.compose.take() else {
            return false;
        };
        if draft.to.trim().is_empty() {
            self.compose = Some(draft);
            self.status = "Add a recipient before sending".into();
            return false;
        }
        let payload = ComposePayload {
            from: draft.from,
            to: draft.to,
            cc: String::new(),
            bcc: String::new(),
            subject: draft.subject,
            body: draft.body,
            parent: draft.reply_to_message,
            mode: draft.reply_to_thread.map(|_| "reply".to_string()),
        };
        if let Some(engine) = &self.engine {
            let _ = engine.queue_compose_and_send(&payload);
        } else {
            let store = self.store.lock().expect("store lock");
            if let Ok(serialized) = serde_json::to_string(&payload) {
                let _ = store.enqueue_outbox(OutboxKind::ComposeAndSend, serialized);
            }
        }
        self.status = "Queued message in offline outbox".into();
        self.refresh_from_store();
        true
    }

    pub fn active_presence(&self) -> Vec<PresenceActor> {
        let Some(conv) = self.selected_conversation() else {
            return Vec::new();
        };
        let self_email = self.actor_email.to_ascii_lowercase();
        self.presence
            .get(&conv.thread_id)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|a| a.email.to_ascii_lowercase() != self_email)
            .collect()
    }

    /// Handles an incoming `LiveEvent` from `/api/v1/live`. Returns `true`
    /// when the caller should trigger an incremental `SyncEngine::sync_once()`.
    pub fn apply_live_event(&mut self, event: LiveEvent) -> bool {
        match event {
            LiveEvent::Presence { thread_id, actors } => {
                if actors.is_empty() {
                    self.presence.remove(&thread_id);
                } else {
                    self.presence.insert(thread_id, actors);
                }
                false
            }
            LiveEvent::Mail { .. } | LiveEvent::Change { .. } => true,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_state_supports_demo_seed_fts5_search_triage_and_presence() {
        let store = Arc::new(Mutex::new(MailStore::open_in_memory().unwrap()));
        let mut state = DesktopState::new(store, None);
        state.seed_demo_if_empty();

        assert_eq!(state.conversations.len(), 2);
        assert_eq!(state.selected_conversation().unwrap().thread_id, "demo-t1");
        assert_eq!(state.selected_thread.len(), 2);
        assert_eq!(state.active_presence().len(), 1);

        // Search filters instantaneously via FTS5.
        state.set_search_query("benchmarks".into());
        assert_eq!(state.conversations.len(), 1);
        assert_eq!(state.conversations[0].thread_id, "demo-t2");
        state.set_search_query(String::new());

        // Assignment filter switches between Mine and Unassigned.
        state.set_assign_filter(AssignFilter::Mine);
        assert_eq!(state.conversations.len(), 1);
        assert_eq!(state.conversations[0].thread_id, "demo-t1");
        state.set_assign_filter(AssignFilter::Unassigned);
        assert_eq!(state.conversations.len(), 1);
        assert_eq!(state.conversations[0].thread_id, "demo-t2");
        state.set_assign_filter(AssignFilter::All);

        // Clearing the filter preserves selection on demo-t2; archiving it leaves demo-t1.
        assert_eq!(state.selected_conversation().unwrap().thread_id, "demo-t2");
        assert!(state.run_selected_action("archive", None));
        assert_eq!(state.conversations.len(), 1);
        assert_eq!(state.selected_conversation().unwrap().thread_id, "demo-t1");

        // Reply + outbox queue.
        state.open_reply();
        assert!(state.compose.is_some());
        assert!(state.queue_compose_send());
        assert_eq!(state.outbox_pending, 1);

        // Live presence update escalates demo-t1 to Replying.
        let needs_sync = state.apply_live_event(LiveEvent::Presence {
            thread_id: "demo-t1".into(),
            actors: vec![PresenceActor {
                email: "sam@acme.dev".into(),
                name: Some("Sam".into()),
                state: PresenceState::Replying,
            }],
        });
        assert!(!needs_sync);
        assert_eq!(state.active_presence().len(), 1);
        assert_eq!(state.active_presence()[0].state, PresenceState::Replying);
    }
}
