use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use powerbox_core::auth::{new_uuid_v4, now_ms};
use powerbox_core::live::LiveEvent;
use powerbox_core::models::{
    ActInput, Actor, AddressInfo, ComposePayload, ConversationSummary, DomainInfo, DraftSummary,
    Message, MetaSnapshot, OutboxItem, OutboxKind, PresenceActor, PresenceState,
};
use powerbox_core::store::{CachedAttachment, ConversationQuery, FolderCounts, MailStore};
use powerbox_core::sync::SyncEngine;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderTab {
    Inbox,
    Starred,
    Snoozed,
    Sent,
    Drafts,
    Outbox,
    Quarantine,
    Archive,
    Trash,
}

impl FolderTab {
    pub const PRIMARY: [FolderTab; 6] = [
        FolderTab::Inbox,
        FolderTab::Starred,
        FolderTab::Snoozed,
        FolderTab::Sent,
        FolderTab::Drafts,
        FolderTab::Outbox,
    ];

    pub const MORE: [FolderTab; 3] = [
        FolderTab::Quarantine,
        FolderTab::Archive,
        FolderTab::Trash,
    ];

    pub const ALL: [FolderTab; 9] = [
        FolderTab::Inbox,
        FolderTab::Starred,
        FolderTab::Snoozed,
        FolderTab::Sent,
        FolderTab::Drafts,
        FolderTab::Outbox,
        FolderTab::Quarantine,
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
            FolderTab::Outbox => "outbox",
            FolderTab::Quarantine => "quarantine",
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
            FolderTab::Outbox => "Outbox",
            FolderTab::Quarantine => "Quarantine",
            FolderTab::Archive => "Archive",
            FolderTab::Trash => "Trash",
        }
    }

    pub fn icon(self) -> &'static str {
        match self {
            FolderTab::Inbox => "icons/inbox.svg",
            FolderTab::Starred => "icons/star.svg",
            FolderTab::Snoozed => "icons/clock.svg",
            FolderTab::Sent => "icons/send.svg",
            FolderTab::Drafts => "icons/file-pen.svg",
            FolderTab::Outbox => "icons/refresh.svg",
            FolderTab::Quarantine => "icons/shield-alert.svg",
            FolderTab::Archive => "icons/archive.svg",
            FolderTab::Trash => "icons/trash.svg",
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComposeState {
    pub draft_id: Option<String>,
    pub from: String,
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub show_cc_bcc: bool,
    pub subject: String,
    pub body: String,
    pub reply_to_thread: Option<String>,
    pub reply_to_message: Option<String>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PendingSend {
    pub id: u64,
    pub draft: ComposeState,
    pub remaining_secs: u8,
}

#[derive(Debug, Clone)]
pub struct ToastState {
    pub message: String,
    pub undo: Option<ActInput>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UiPrefs {
    pub theme_key: String,
    pub dark_mode: bool,
    pub sidebar_collapsed: bool,
    pub undo_send_secs: u8,
}

impl Default for UiPrefs {
    fn default() -> Self {
        Self {
            theme_key: "cobalt".into(),
            dark_mode: false,
            sidebar_collapsed: false,
            undo_send_secs: 5,
        }
    }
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
    pub blocked_senders: Vec<String>,
    pub actor_email: String,
    pub counts: FolderCounts,
    pub conversations: Vec<ConversationSummary>,
    pub drafts: Vec<DraftSummary>,
    pub outbox_items: Vec<OutboxItem>,
    pub selected_index: usize,
    pub checked_threads: HashSet<String>,
    pub selected_thread: Vec<Message>,
    pub expanded_messages: HashSet<String>,
    pub expanded_quotes: HashSet<String>,
    pub expanded_headers: HashSet<String>,
    pub presence: HashMap<String, Vec<PresenceActor>>,
    pub compose: Option<ComposeState>,
    pub pending_send: Option<PendingSend>,
    pub toast: Option<ToastState>,
    pub status: String,
    pub outbox_pending: usize,
    pub last_query_us: u128,
    next_send_id: u64,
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
            blocked_senders: Vec::new(),
            actor_email: String::new(),
            counts: FolderCounts::default(),
            conversations: Vec::new(),
            drafts: Vec::new(),
            outbox_items: Vec::new(),
            selected_index: 0,
            checked_threads: HashSet::new(),
            selected_thread: Vec::new(),
            expanded_messages: HashSet::new(),
            expanded_quotes: HashSet::new(),
            expanded_headers: HashSet::new(),
            presence: HashMap::new(),
            compose: None,
            pending_send: None,
            toast: None,
            status: "Ready".into(),
            outbox_pending: 0,
            last_query_us: 0,
            next_send_id: 1,
        };
        state.refresh_from_store();
        state
    }

    /// Seeds a realistic multi-domain workspace when the local mirror is empty
    /// and no remote server credentials are configured yet.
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
            cursor: 9,
            actor: Actor {
                email: "alex@acme.dev".into(),
                admin: true,
                send: true,
                id: Some("u-demo".into()),
                name: Some("Alex Chen".into()),
                addresses: None,
            },
            storage_used: 204_800,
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
                    address: "billing@acme.dev".into(),
                    display_name: Some("Acme Billing".into()),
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
            blocked_senders: vec!["spam-blast@cold-leads.example".into()],
        };
        let messages = vec![
            Message {
                id: "demo-m0".into(),
                address: "support@acme.dev".into(),
                folder: "inbox".into(),
                sender: "maya@northstar.co".into(),
                sender_name: Some("Maya Lin".into()),
                recipient: "support@acme.dev".into(),
                subject: "Upgrading to Powerbox Cloud Team (5 seats)".into(),
                body: "Hey Acme team — we're evaluating Powerbox Cloud for our 4-person engineering studio. Does Team include unlimited custom domains with any registrar?".into(),
                created_at: now - 42 * 60_000,
                unread: false,
                starred: false,
                thread_id: "demo-t1".into(),
                reply_id: None,
                reply_to: None,
                internet_id: Some("<demo-m0@northstar.co>".into()),
                delivery: "received".into(),
                attachments: vec![],
                raw_bytes: 1_800,
                sent_by: None,
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["customers".into(), "priority".into()],
            },
            Message {
                id: "demo-m1".into(),
                address: "support@acme.dev".into(),
                folder: "sent".into(),
                sender: "support@acme.dev".into(),
                sender_name: Some("Acme Support".into()),
                recipient: "maya@northstar.co".into(),
                subject: "Re: Upgrading to Powerbox Cloud Team (5 seats)".into(),
                body: "Yes! Team ($89/yr) includes 5 seats, unlimited custom domains across any registrar, catch-all routing, 100 GB pooled storage, and our isolated Paid sending pool.\n\nOn Sat, Maya Lin wrote:\n> Hey Acme team — we're evaluating Powerbox Cloud for our 4-person engineering studio.".into(),
                created_at: now - 24 * 60_000,
                unread: false,
                starred: false,
                thread_id: "demo-t1".into(),
                reply_id: Some("demo-m0".into()),
                reply_to: None,
                internet_id: Some("<demo-m1@acme.dev>".into()),
                delivery: "accepted".into(),
                attachments: vec![],
                raw_bytes: 2_100,
                sent_by: Some("priya@acme.dev".into()),
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["customers".into(), "priority".into()],
            },
            Message {
                id: "demo-m2".into(),
                address: "support@acme.dev".into(),
                folder: "inbox".into(),
                sender: "maya@northstar.co".into(),
                sender_name: Some("Maya Lin".into()),
                recipient: "support@acme.dev".into(),
                subject: "Re: Upgrading to Powerbox Cloud Team (5 seats)".into(),
                body: "Amazing — we moved all four of our startup domains over from Google Workspace this morning. MX and DKIM verified in under two minutes via https://powerbox.email/docs and search feels instant.\n\nCan we enable catch-all on mailto:billing@northstar.co too? Attached our domain checklist.\n\nOn Sat, Acme Support wrote:\n> Yes! Team ($89/yr) includes 5 seats, unlimited custom domains across any registrar.".into(),
                created_at: now - 7 * 60_000,
                unread: true,
                starred: true,
                thread_id: "demo-t1".into(),
                reply_id: Some("demo-m1".into()),
                reply_to: None,
                internet_id: Some("<demo-m2@northstar.co>".into()),
                delivery: "received".into(),
                attachments: vec!["migration-checklist.pdf".into(), "dns-zones.csv".into()],
                raw_bytes: 14_200,
                sent_by: None,
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["customers".into(), "priority".into()],
            },
            Message {
                id: "demo-m3".into(),
                address: "hello@sideproject.io".into(),
                folder: "inbox".into(),
                sender: "notifications@github.com".into(),
                sender_name: Some("GitHub".into()),
                recipient: "hello@sideproject.io".into(),
                subject: "[powerbox] Native macOS GPUI benchmarks vs Electron".into(),
                body: "<h3>Native macOS GPUI benchmarks vs Electron</h3><p>Latest release build highlights for <strong>Powerbox Desktop</strong>:</p><ul><li>Stripped thin-LTO release bundle weighs just <strong>14.3 MiB</strong></li><li>Local <code>SQLite + FTS5</code> search runs in <code>&lt;0.5ms</code></li><li>Zero Electron bloat with native v1 delta sync on <a href=\"https://github.com/powerboxemail/powerbox\">github.com/powerboxemail/powerbox</a></li></ul><p>Questions? Reply or write <a href=\"mailto:dev@powerbox.email\">dev@powerbox.email</a>.</p><img src=\"https://notifications.github.com/beacon/tracking-pixel.gif\" alt=\"Notification beacon\" />".into(),
                created_at: now - 52 * 60_000,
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
            Message {
                id: "demo-m4".into(),
                address: "billing@acme.dev".into(),
                folder: "inbox".into(),
                sender: "receipts@stripe.com".into(),
                sender_name: Some("Stripe".into()),
                recipient: "billing@acme.dev".into(),
                subject: "Your April payout of $4,280.00 is on the way".into(),
                body: "A payout of $4,280.00 USD from Powerbox Cloud subscriptions (Solo & Team annual plans) has been initiated to your bank account ending in 4242.".into(),
                created_at: now - 3 * 3_600_000,
                unread: false,
                starred: true,
                thread_id: "demo-t3".into(),
                reply_id: None,
                reply_to: None,
                internet_id: Some("<demo-m4@stripe.com>".into()),
                delivery: "received".into(),
                attachments: vec!["payout-apr-2026.pdf".into()],
                raw_bytes: 9_800,
                sent_by: None,
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["receipts".into()],
            },
            Message {
                id: "demo-m5".into(),
                address: "alex@acme.dev".into(),
                folder: "inbox".into(),
                sender: "devon@cloudflare.example".into(),
                sender_name: Some("Devon Park".into()),
                recipient: "alex@acme.dev".into(),
                subject: "Re: Per-tenant SQLite Durable Objects latency".into(),
                body: "Saw your write-up on isolating every Cloud workspace in its own SQLite Durable Object + prefixed R2 keys. Zero cross-tenant query surface and sub-millisecond reads is a really clean architecture.".into(),
                created_at: now - 8 * 3_600_000,
                unread: false,
                starred: false,
                thread_id: "demo-t4".into(),
                reply_id: None,
                reply_to: None,
                internet_id: Some("<demo-m5@cloudflare.example>".into()),
                delivery: "received".into(),
                attachments: vec![],
                raw_bytes: 2_650,
                sent_by: None,
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["engineering".into()],
            },
            Message {
                id: "demo-m6".into(),
                address: "alex@acme.dev".into(),
                folder: "archive".into(),
                sender: "security@powerbox.email".into(),
                sender_name: Some("Powerbox Security".into()),
                recipient: "alex@acme.dev".into(),
                subject: "DKIM & DMARC verification passed for acme.dev".into(),
                body: "All three SES Easy DKIM CNAME records, MX gateways (mx1 & mx2), SPF, and DMARC policy verified cleanly. Outbound mail is routed through the isolated Paid IP pool.".into(),
                created_at: now - 26 * 3_600_000,
                unread: false,
                starred: false,
                thread_id: "demo-t5".into(),
                reply_id: None,
                reply_to: None,
                internet_id: Some("<demo-m6@powerbox.email>".into()),
                delivery: "received".into(),
                attachments: vec![],
                raw_bytes: 2_100,
                sent_by: None,
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["dns".into()],
            },
            Message {
                id: "demo-m7".into(),
                address: "billing@acme.dev".into(),
                folder: "quarantine".into(),
                sender: "urgent-wire@spoofed-vendor.example".into(),
                sender_name: Some("Accounts Payable".into()),
                recipient: "billing@acme.dev".into(),
                subject: "URGENT: Updated wire instructions for Invoice #99104".into(),
                body: "Scam Shield quarantined this message before your inbox: failed DMARC alignment and suspicious wire-transfer urgency from a first-time sender.".into(),
                created_at: now - 4 * 3_600_000,
                unread: true,
                starred: false,
                thread_id: "demo-t6".into(),
                reply_id: None,
                reply_to: None,
                internet_id: Some("<demo-m7@spoofed-vendor.example>".into()),
                delivery: "received".into(),
                attachments: vec![],
                raw_bytes: 1_900,
                sent_by: None,
                prior_folder: None,
                snoozed_until: None,
                woke_at: None,
                labels: vec!["spam".into()],
            },
        ];

        let demo_draft = ComposeState {
            draft_id: Some("demo-draft-1".into()),
            from: "alex@acme.dev".into(),
            to: "founders@northstar.co".into(),
            cc: "priya@acme.dev".into(),
            bcc: String::new(),
            show_cc_bcc: true,
            subject: "Powerbox Cloud Team onboarding notes".into(),
            body: "Hi Maya,\n\nSharing your catch-all setup steps and scoped MCP API key checklist for Northstar.".into(),
            reply_to_thread: None,
            reply_to_message: None,
            mode: None,
        };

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
            if let Ok(full_json) = serde_json::to_string(&demo_draft) {
                let _ = s.save_local_draft(
                    &DraftSummary {
                        id: "demo-draft-1".into(),
                        from: demo_draft.from.clone(),
                        to: demo_draft.to.clone(),
                        subject: demo_draft.subject.clone(),
                        snippet: demo_draft.body.chars().take(120).collect(),
                        updated_at: now - 15 * 60_000,
                    },
                    &full_json,
                );
            }
        }
        self.presence.insert(
            "demo-t1".into(),
            vec![PresenceActor {
                email: "priya@acme.dev".into(),
                name: Some("Priya Patel".into()),
                state: PresenceState::Viewing,
            }],
        );
        self.status = "Local preview".into();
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

    pub fn unread_for_scope(&self, scope: Option<&str>) -> usize {
        match scope {
            None => self.counts.inbox_unread,
            Some(s) if s.starts_with('@') => {
                let suffix = s.to_ascii_lowercase();
                self.counts
                    .by_address
                    .iter()
                    .filter(|(addr, _)| addr.ends_with(&suffix))
                    .map(|(_, n)| *n)
                    .sum()
            }
            Some(addr) => *self
                .counts
                .by_address
                .get(&addr.to_ascii_lowercase())
                .unwrap_or(&0),
        }
    }

    pub fn folder_badge(&self, tab: FolderTab) -> usize {
        match tab {
            FolderTab::Inbox => self.unread_for_scope(self.scope.as_deref()),
            FolderTab::Drafts => self.counts.drafts,
            FolderTab::Snoozed => self.counts.snoozed,
            FolderTab::Outbox => self.counts.outbox,
            FolderTab::Quarantine => self.counts.quarantine,
            _ => 0,
        }
    }

    fn reset_expanded_for_thread(&mut self) {
        self.expanded_messages.clear();
        self.expanded_quotes.clear();
        self.expanded_headers.clear();
        for m in &self.selected_thread {
            if m.unread {
                self.expanded_messages.insert(m.id.clone());
            }
        }
        if let Some(latest) = self.selected_thread.last() {
            self.expanded_messages.insert(latest.id.clone());
        }
    }

    pub fn toggle_message_expanded(&mut self, id: &str) {
        if !self.expanded_messages.remove(id) {
            self.expanded_messages.insert(id.to_string());
        }
    }

    pub fn toggle_quote_expanded(&mut self, id: &str) {
        if !self.expanded_quotes.remove(id) {
            self.expanded_quotes.insert(id.to_string());
        }
    }

    pub fn toggle_headers_expanded(&mut self, id: &str) {
        if !self.expanded_headers.remove(id) {
            self.expanded_headers.insert(id.to_string());
        }
    }

    pub fn all_messages_expanded(&self) -> bool {
        !self.selected_thread.is_empty()
            && self
                .selected_thread
                .iter()
                .all(|m| self.expanded_messages.contains(&m.id))
    }

    pub fn toggle_expand_all(&mut self) {
        if self.all_messages_expanded() {
            self.expanded_messages.clear();
        } else {
            self.expanded_messages = self
                .selected_thread
                .iter()
                .map(|m| m.id.clone())
                .collect();
        }
    }

    pub fn refresh_from_store(&mut self) {
        let start = Instant::now();
        let store = self.store.lock().expect("store lock");
        self.domains = store.list_domains().unwrap_or_default();
        self.addresses = store.list_addresses().unwrap_or_default();
        self.blocked_senders = store.list_blocked_senders().unwrap_or_default();
        self.actor_email = store.actor_email().unwrap_or_default();
        self.counts = store.folder_counts().unwrap_or_default();
        self.outbox_pending = self.counts.outbox;
        self.drafts = store.list_drafts().unwrap_or_default();
        self.outbox_items = store.list_outbox_items().unwrap_or_default();

        let prev_thread_id = self
            .conversations
            .get(self.selected_index)
            .map(|c| c.thread_id.clone());

        if matches!(self.folder, FolderTab::Drafts | FolderTab::Outbox) {
            self.conversations.clear();
            self.selected_thread.clear();
            self.expanded_messages.clear();
            self.checked_threads.clear();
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

        let visible_ids: HashSet<&str> = self
            .conversations
            .iter()
            .map(|c| c.thread_id.as_str())
            .collect();
        self.checked_threads
            .retain(|id| visible_ids.contains(id.as_str()));

        let thread_changed = if let Some(prev_id) = prev_thread_id {
            if let Some(idx) = self
                .conversations
                .iter()
                .position(|c| c.thread_id == prev_id)
            {
                self.selected_index = idx;
                false
            } else {
                self.selected_index = self
                    .selected_index
                    .min(self.conversations.len().saturating_sub(1));
                true
            }
        } else {
            self.selected_index = self
                .selected_index
                .min(self.conversations.len().saturating_sub(1));
            true
        };

        self.selected_thread = self
            .conversations
            .get(self.selected_index)
            .map(|c| {
                store
                    .get_thread(&c.thread_id, self.folder == FolderTab::Trash)
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        drop(store);

        if thread_changed || self.expanded_messages.is_empty() {
            self.reset_expanded_for_thread();
        }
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
            drop(store);
            self.reset_expanded_for_thread();
        }
    }

    /// Opens a conversation and quietly marks it read if it was unread,
    /// mirroring Powerbox Web's reader behavior.
    pub fn open_conversation_and_read(&mut self, index: usize) -> bool {
        self.select_index(index);
        let unread_tid = self
            .selected_conversation()
            .filter(|c| c.unread)
            .map(|c| c.thread_id.clone());
        let Some(tid) = unread_tid else {
            return false;
        };
        let input = ActInput {
            action: "read".into(),
            threads: Some(vec![tid]),
            ids: None,
            until: None,
            label: None,
            pattern: None,
            existing: None,
            assignee: None,
        };
        self.apply_act_input(input)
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

    pub fn toggle_checked(&mut self, thread_id: &str) {
        if !self.checked_threads.remove(thread_id) {
            self.checked_threads.insert(thread_id.to_string());
        }
    }

    pub fn toggle_check_selected(&mut self) {
        if let Some(tid) = self.selected_conversation().map(|c| c.thread_id.clone()) {
            self.toggle_checked(&tid);
        }
    }

    pub fn toggle_select_all(&mut self) {
        if !self.checked_threads.is_empty()
            && self.checked_threads.len() == self.conversations.len()
        {
            self.checked_threads.clear();
        } else {
            self.checked_threads = self
                .conversations
                .iter()
                .map(|c| c.thread_id.clone())
                .collect();
        }
    }

    pub fn clear_checked(&mut self) {
        self.checked_threads.clear();
    }

    pub fn run_bulk_action(&mut self, action: &str) -> bool {
        let threads: Vec<String> = self.checked_threads.iter().cloned().collect();
        if threads.is_empty() {
            return self.run_selected_action(action, None);
        }
        let count = threads.len();
        let undo = inverse_bulk_action(&threads, action);
        let input = ActInput {
            action: action.to_string(),
            threads: Some(threads),
            ids: None,
            until: None,
            label: None,
            pattern: None,
            existing: None,
            assignee: None,
        };
        if !self.apply_act_input(input) {
            return false;
        }
        self.checked_threads.clear();
        let label = format!("{} ({count})", describe_action(action, None));
        self.toast = Some(ToastState {
            message: label.clone(),
            undo,
        });
        self.status = label;
        true
    }

    pub fn set_folder(&mut self, folder: FolderTab) {
        self.folder = folder;
        self.selected_index = 0;
        self.checked_threads.clear();
        self.refresh_from_store();
        self.reset_expanded_for_thread();
    }

    pub fn set_scope(&mut self, scope: Option<String>) {
        self.scope = scope;
        self.selected_index = 0;
        self.checked_threads.clear();
        self.refresh_from_store();
        self.reset_expanded_for_thread();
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

    fn apply_act_input(&mut self, input: ActInput) -> bool {
        if let Some(engine) = &self.engine {
            if let Err(err) = engine.queue_action(input) {
                self.status = format!("Action failed: {err}");
                return false;
            }
        } else {
            let mut store = self.store.lock().expect("store lock");
            let actor = self.actor_email.clone();
            let _ = store.apply_optimistic_action(&input, &actor);
            if self.connected_server.is_some()
                && let Ok(payload) = serde_json::to_string(&input)
            {
                let _ = store.enqueue_outbox(OutboxKind::Action, payload);
            }
        }
        self.refresh_from_store();
        true
    }

    pub fn run_selected_action(&mut self, action: &str, assignee: Option<String>) -> bool {
        let Some(conv) = self.selected_conversation().cloned() else {
            return false;
        };
        let undo = inverse_action(&conv, action);
        let label = describe_action(action, assignee.as_deref());
        let input = ActInput {
            action: action.to_string(),
            threads: Some(vec![conv.thread_id]),
            ids: None,
            until: None,
            label: None,
            pattern: None,
            existing: None,
            assignee,
        };
        if !self.apply_act_input(input) {
            return false;
        }
        self.toast = Some(ToastState {
            message: label.clone(),
            undo,
        });
        self.status = label;
        true
    }

    pub fn toggle_star_thread(&mut self, thread_id: &str, currently_starred: bool) -> bool {
        let action = if currently_starred { "unstar" } else { "star" };
        let input = ActInput {
            action: action.into(),
            threads: Some(vec![thread_id.to_string()]),
            ids: None,
            until: None,
            label: None,
            pattern: None,
            existing: None,
            assignee: None,
        };
        self.apply_act_input(input)
    }

    pub fn block_sender_pattern(&mut self, pattern: &str) -> bool {
        let clean = pattern.trim().to_ascii_lowercase();
        if clean.is_empty() {
            return false;
        }
        let input = ActInput {
            action: "block".into(),
            threads: None,
            ids: None,
            until: None,
            label: None,
            pattern: Some(clean.clone()),
            existing: Some(true),
            assignee: None,
        };
        if !self.apply_act_input(input) {
            return false;
        }
        let undo = ActInput {
            action: "unblock".into(),
            threads: None,
            ids: None,
            until: None,
            label: None,
            pattern: Some(clean.clone()),
            existing: None,
            assignee: None,
        };
        let msg = format!("Blocked {clean}");
        self.toast = Some(ToastState {
            message: msg.clone(),
            undo: Some(undo),
        });
        self.status = msg;
        true
    }

    pub fn unblock_sender_pattern(&mut self, pattern: &str) -> bool {
        let clean = pattern.trim().to_ascii_lowercase();
        if clean.is_empty() {
            return false;
        }
        let input = ActInput {
            action: "unblock".into(),
            threads: None,
            ids: None,
            until: None,
            label: None,
            pattern: Some(clean.clone()),
            existing: None,
            assignee: None,
        };
        if !self.apply_act_input(input) {
            return false;
        }
        self.status = format!("Unblocked {clean}");
        true
    }

    pub fn undo_last(&mut self) -> bool {
        let Some(undo) = self.toast.take().and_then(|t| t.undo) else {
            return false;
        };
        let ok = self.apply_act_input(undo);
        if ok {
            self.status = "Undone".into();
        }
        ok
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

    pub fn toggle_mute(&mut self) -> bool {
        let muted = self
            .selected_conversation()
            .map(|c| c.muted)
            .unwrap_or(false);
        self.run_selected_action(if muted { "unmute" } else { "mute" }, None)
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

    pub fn snooze_selected(&mut self, until_ms: i64, label: &str) -> bool {
        let Some(conv) = self.selected_conversation().cloned() else {
            return false;
        };
        let input = ActInput {
            action: "snooze".into(),
            threads: Some(vec![conv.thread_id.clone()]),
            ids: None,
            until: Some(until_ms),
            label: None,
            pattern: None,
            existing: None,
            assignee: None,
        };
        if !self.apply_act_input(input) {
            return false;
        }
        let undo = ActInput {
            action: "unsnooze".into(),
            threads: Some(vec![conv.thread_id]),
            ids: None,
            until: None,
            label: None,
            pattern: None,
            existing: None,
            assignee: None,
        };
        let msg = format!("Snoozed until {label}");
        self.toast = Some(ToastState {
            message: msg.clone(),
            undo: Some(undo),
        });
        self.status = msg;
        true
    }

    pub fn add_label_selected(&mut self, raw_label: &str) -> bool {
        let clean = raw_label.trim().to_ascii_lowercase();
        if clean.is_empty() || clean.len() > 40 {
            return false;
        }
        let Some(conv) = self.selected_conversation().cloned() else {
            return false;
        };
        let input = ActInput {
            action: "label".into(),
            threads: Some(vec![conv.thread_id.clone()]),
            ids: None,
            until: None,
            label: Some(clean.clone()),
            pattern: None,
            existing: None,
            assignee: None,
        };
        if !self.apply_act_input(input) {
            return false;
        }
        let undo = ActInput {
            action: "unlabel".into(),
            threads: Some(vec![conv.thread_id]),
            ids: None,
            until: None,
            label: Some(clean.clone()),
            pattern: None,
            existing: None,
            assignee: None,
        };
        let msg = format!("Labeled \"{clean}\"");
        self.toast = Some(ToastState {
            message: msg.clone(),
            undo: Some(undo),
        });
        self.status = msg;
        true
    }

    pub fn remove_label_selected(&mut self, raw_label: &str) -> bool {
        let clean = raw_label.trim().to_ascii_lowercase();
        if clean.is_empty() {
            return false;
        }
        let Some(conv) = self.selected_conversation().cloned() else {
            return false;
        };
        let input = ActInput {
            action: "unlabel".into(),
            threads: Some(vec![conv.thread_id.clone()]),
            ids: None,
            until: None,
            label: Some(clean.clone()),
            pattern: None,
            existing: None,
            assignee: None,
        };
        if !self.apply_act_input(input) {
            return false;
        }
        let undo = ActInput {
            action: "label".into(),
            threads: Some(vec![conv.thread_id]),
            ids: None,
            until: None,
            label: Some(clean.clone()),
            pattern: None,
            existing: None,
            assignee: None,
        };
        let msg = format!("Removed label \"{clean}\"");
        self.toast = Some(ToastState {
            message: msg.clone(),
            undo: Some(undo),
        });
        self.status = msg;
        true
    }

    pub fn open_compose(&mut self) {
        let default_from = self
            .addresses
            .first()
            .map(|a| a.address.clone())
            .unwrap_or_else(|| self.actor_email.clone());
        self.compose = Some(ComposeState {
            draft_id: None,
            from: default_from,
            to: String::new(),
            cc: String::new(),
            bcc: String::new(),
            show_cc_bcc: false,
            subject: String::new(),
            body: String::new(),
            reply_to_thread: None,
            reply_to_message: None,
            mode: None,
        });
    }

    pub fn open_reply(&mut self) {
        self.open_reply_mode("reply");
    }

    pub fn open_reply_mode(&mut self, mode: &str) {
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
        let prefix = if mode == "forward" { "Fwd: " } else { "Re: " };
        let subject = if conv
            .subject
            .to_ascii_lowercase()
            .starts_with(&prefix.to_ascii_lowercase())
        {
            conv.subject.clone()
        } else {
            format!("{prefix}{}", conv.subject)
        };
        let to = if mode == "forward" {
            String::new()
        } else {
            conv.sender.clone()
        };
        let body = if mode == "forward" {
            self.selected_thread
                .last()
                .map(|m| {
                    format!(
                        "\n\n---------- Forwarded message ----------\nFrom: {}\nSubject: {}\n\n{}",
                        m.sender, m.subject, m.body
                    )
                })
                .unwrap_or_default()
        } else {
            String::new()
        };
        self.compose = Some(ComposeState {
            draft_id: None,
            from: conv.address.clone(),
            to,
            cc: String::new(),
            bcc: String::new(),
            show_cc_bcc: mode == "replyAll",
            subject,
            body,
            reply_to_thread: Some(conv.thread_id),
            reply_to_message: parent_id,
            mode: Some(mode.to_string()),
        });
    }

    pub fn cycle_compose_from(&mut self) {
        let Some(draft) = &mut self.compose else {
            return;
        };
        let active: Vec<String> = self
            .addresses
            .iter()
            .filter(|a| a.active)
            .map(|a| a.address.clone())
            .collect();
        if active.len() < 2 {
            return;
        }
        let next = active
            .iter()
            .position(|a| a.eq_ignore_ascii_case(&draft.from))
            .map(|i| (i + 1) % active.len())
            .unwrap_or(0);
        draft.from = active[next].clone();
    }

    pub fn save_current_draft(&mut self) -> bool {
        let Some(draft) = &mut self.compose else {
            return false;
        };
        let id = draft
            .draft_id
            .get_or_insert_with(new_uuid_v4)
            .clone();
        let summary = DraftSummary {
            id: id.clone(),
            from: draft.from.clone(),
            to: draft.to.clone(),
            subject: draft.subject.clone(),
            snippet: draft.body.chars().take(120).collect(),
            updated_at: now_ms(),
        };
        let Ok(full_json) = serde_json::to_string(draft) else {
            return false;
        };
        {
            let store = self.store.lock().expect("store lock");
            let _ = store.save_local_draft(&summary, &full_json);
        }
        self.status = "Draft saved".into();
        self.toast = Some(ToastState {
            message: "Draft saved".into(),
            undo: None,
        });
        self.refresh_from_store();
        true
    }

    pub fn open_saved_draft(&mut self, draft_id: &str) -> bool {
        let loaded = {
            let store = self.store.lock().expect("store lock");
            store.get_local_draft_full(draft_id).ok().flatten()
        };
        if let Some(raw) = loaded
            && let Ok(parsed) = serde_json::from_str::<ComposeState>(&raw)
        {
            self.compose = Some(parsed);
            return true;
        }
        if let Some(d) = self.drafts.iter().find(|d| d.id == draft_id).cloned() {
            self.compose = Some(ComposeState {
                draft_id: Some(d.id),
                from: d.from,
                to: d.to,
                cc: String::new(),
                bcc: String::new(),
                show_cc_bcc: false,
                subject: d.subject,
                body: d.snippet,
                reply_to_thread: None,
                reply_to_message: None,
                mode: None,
            });
            return true;
        }
        false
    }

    pub fn delete_saved_draft(&mut self, draft_id: &str) {
        {
            let store = self.store.lock().expect("store lock");
            let _ = store.delete_local_draft(draft_id);
        }
        if self
            .compose
            .as_ref()
            .and_then(|c| c.draft_id.as_deref())
            == Some(draft_id)
        {
            self.compose = None;
        }
        self.status = "Draft deleted".into();
        self.refresh_from_store();
    }

    pub fn cancel_outbox_item(&mut self, id: &str) {
        {
            let store = self.store.lock().expect("store lock");
            let _ = store.complete_outbox(id);
        }
        self.status = "Cancelled queued item".into();
        self.refresh_from_store();
    }

    /// Starts Undo Send countdown when `delay_secs > 0`, otherwise queues immediately.
    pub fn begin_compose_send(&mut self, delay_secs: u8) -> Result<Option<u64>, String> {
        let Some(draft) = self.compose.take() else {
            return Err("No active draft".into());
        };
        if draft.to.trim().is_empty() {
            self.compose = Some(draft);
            self.status = "Add a recipient before sending".into();
            return Err("Add a recipient before sending".into());
        }
        if delay_secs == 0 {
            self.commit_draft_to_outbox(draft);
            return Ok(None);
        }
        let id = self.next_send_id;
        self.next_send_id += 1;
        self.pending_send = Some(PendingSend {
            id,
            draft,
            remaining_secs: delay_secs,
        });
        self.status = format!("Sending in {delay_secs}s…");
        Ok(Some(id))
    }

    pub fn undo_pending_send(&mut self) -> bool {
        let Some(pending) = self.pending_send.take() else {
            return false;
        };
        self.compose = Some(pending.draft);
        self.status = "Send cancelled — draft reopened".into();
        true
    }

    pub fn commit_pending_send(&mut self, send_id: u64) -> bool {
        let matches = self
            .pending_send
            .as_ref()
            .map(|p| p.id == send_id)
            .unwrap_or(false);
        if !matches {
            return false;
        }
        if let Some(pending) = self.pending_send.take() {
            self.commit_draft_to_outbox(pending.draft);
            return true;
        }
        false
    }

    pub fn queue_compose_send(&mut self) -> bool {
        self.begin_compose_send(0).is_ok()
    }

    fn commit_draft_to_outbox(&mut self, draft: ComposeState) {
        if let Some(did) = &draft.draft_id {
            let store = self.store.lock().expect("store lock");
            let _ = store.delete_local_draft(did);
        }
        let payload = ComposePayload {
            from: draft.from.clone(),
            to: draft.to.clone(),
            cc: draft.cc.clone(),
            bcc: draft.bcc.clone(),
            subject: draft.subject.clone(),
            body: draft.body.clone(),
            parent: draft.reply_to_message.clone(),
            mode: draft.mode.clone(),
        };
        if let Some(engine) = &self.engine {
            let _ = engine.queue_compose_and_send(&payload);
        } else {
            let mut store = self.store.lock().expect("store lock");
            if let Ok(serialized) = serde_json::to_string(&payload) {
                let _ = store.enqueue_outbox(OutboxKind::ComposeAndSend, serialized);
            }
            // In local preview mode, also show the sent reply immediately in Sent / thread.
            if self.connected_server.is_none() {
                let msg_id = new_uuid_v4();
                let tid = draft.reply_to_thread.unwrap_or_else(|| msg_id.clone());
                let _ = store.upsert_messages(&[Message {
                    id: msg_id,
                    address: draft.from.clone(),
                    folder: "sent".into(),
                    sender: draft.from,
                    sender_name: Some("Alex Chen".into()),
                    recipient: draft.to.clone(),
                    subject: draft.subject,
                    body: draft.body,
                    created_at: now_ms(),
                    unread: false,
                    starred: false,
                    thread_id: tid,
                    reply_id: draft.reply_to_message,
                    reply_to: None,
                    internet_id: None,
                    delivery: "accepted".into(),
                    attachments: vec![],
                    raw_bytes: 512,
                    sent_by: Some(self.actor_email.clone()),
                    prior_folder: None,
                    snoozed_until: None,
                    woke_at: None,
                    labels: vec![],
                }]);
            }
        }
        self.toast = Some(ToastState {
            message: format!("Sent to {}", draft.to),
            undo: None,
        });
        self.status = "Message queued in outbox".into();
        self.refresh_from_store();
    }

    pub fn load_ui_prefs(&self) -> UiPrefs {
        let store = self.store.lock().expect("store lock");
        let theme_key = store
            .get_pref("ui.theme")
            .ok()
            .flatten()
            .unwrap_or_else(|| "cobalt".into());
        let dark_mode = store
            .get_pref("ui.dark_mode")
            .ok()
            .flatten()
            .map(|v| v == "1" || v == "true")
            .unwrap_or(false);
        let sidebar_collapsed = store
            .get_pref("ui.sidebar_collapsed")
            .ok()
            .flatten()
            .map(|v| v == "1" || v == "true")
            .unwrap_or(false);
        let undo_send_secs = store
            .get_pref("ui.undo_send_secs")
            .ok()
            .flatten()
            .and_then(|v| v.parse::<u8>().ok())
            .unwrap_or(5);
        UiPrefs {
            theme_key,
            dark_mode,
            sidebar_collapsed,
            undo_send_secs,
        }
    }

    pub fn save_ui_prefs(&self, prefs: &UiPrefs) {
        let store = self.store.lock().expect("store lock");
        let _ = store.set_pref("ui.theme", &prefs.theme_key);
        let _ = store.set_pref("ui.dark_mode", if prefs.dark_mode { "1" } else { "0" });
        let _ = store.set_pref(
            "ui.sidebar_collapsed",
            if prefs.sidebar_collapsed { "1" } else { "0" },
        );
        let _ = store.set_pref("ui.undo_send_secs", &prefs.undo_send_secs.to_string());
    }

    pub fn cache_preview_attachment(
        &self,
        message_id: &str,
        index: usize,
        filename: &str,
    ) -> Result<std::path::PathBuf, String> {
        let cache_key = format!("{message_id}:{index}");
        {
            let store = self.store.lock().expect("store lock");
            if let Ok(Some(hit)) = store.get_cached_attachment(&cache_key) {
                let p = std::path::PathBuf::from(&hit.local_path);
                if p.exists() {
                    return Ok(p);
                }
            }
        }
        let dir = attachment_cache_dir();
        std::fs::create_dir_all(&dir).map_err(|e| format!("cache dir: {e}"))?;
        let safe_name = sanitize_attachment_filename(filename);
        let path = dir.join(format!("{message_id}-{index}-{safe_name}"));
        let content = format!(
            "Powerbox local preview attachment\nFile: {safe_name}\nMessage: {message_id}\nConnect to a Powerbox server to download real R2 attachment bytes.\n"
        );
        std::fs::write(&path, content.as_bytes()).map_err(|e| format!("write cache: {e}"))?;
        let store = self.store.lock().expect("store lock");
        let _ = store.put_cached_attachment(&CachedAttachment {
            cache_key,
            content_type: "text/plain".into(),
            size: content.len() as i64,
            local_path: path.to_string_lossy().into_owned(),
            cached_at: now_ms(),
        });
        Ok(path)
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

/// Splits trailing quoted reply lines (`On ... wrote:` / `> ...`) so the reader
/// can fold them cleanly behind a `•••` button just like Powerbox Web.
pub fn split_quoted_body(body: &str) -> (String, Option<String>) {
    let lines: Vec<&str> = body.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        let is_attribution = trimmed.starts_with("On ") && trimmed.ends_with("wrote:");
        let is_quote_block = trimmed.starts_with('>')
            && idx > 0
            && lines[idx..].iter().all(|l| {
                let t = l.trim();
                t.is_empty() || t.starts_with('>')
            });
        if (is_attribution || is_quote_block) && idx > 0 {
            let main = lines[..idx].join("\n").trim_end().to_string();
            let quoted = lines[idx..].join("\n").trim().to_string();
            if !main.is_empty() && !quoted.is_empty() {
                return (main, Some(quoted));
            }
        }
    }
    (body.to_string(), None)
}

pub fn attachment_cache_dir() -> std::path::PathBuf {
    if let Ok(custom) = std::env::var("POWERBOX_ATTACHMENT_CACHE_DIR") {
        return std::path::PathBuf::from(custom);
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    std::path::PathBuf::from(home)
        .join(".powerbox")
        .join("attachments")
}

/// Strips directory separators, traversal segments, and control characters from
/// untrusted MIME attachment filenames before writing to the local cache.
pub fn sanitize_attachment_filename(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("attachment")
        .trim();
    let cleaned: String = base
        .chars()
        .filter(|&c| !c.is_control() && c != '/' && c != '\\' && c != '\0')
        .collect();
    let cleaned = cleaned.trim_start_matches('.').trim();
    if cleaned.is_empty() {
        "attachment.bin".into()
    } else {
        cleaned.chars().take(120).collect()
    }
}

pub fn open_local_path(path: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(path);
        c
    };
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(path);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", ""]).arg(path);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open attachment: {e}"))
}

fn describe_action(action: &str, assignee: Option<&str>) -> String {
    match action {
        "archive" => "Conversation archived".into(),
        "inbox" => "Moved to Inbox".into(),
        "unsnooze" => "Moved back to Inbox".into(),
        "trash" => "Moved to Trash".into(),
        "restore" => "Conversation restored".into(),
        "delete" => "Deleted forever".into(),
        "spam" => "Reported as spam".into(),
        "notSpam" => "Moved to Inbox".into(),
        "star" => "Starred".into(),
        "unstar" => "Star removed".into(),
        "read" => "Marked as read".into(),
        "unread" => "Marked as unread".into(),
        "mute" => "Conversation muted".into(),
        "unmute" => "Conversation unmuted".into(),
        "assign" => format!("Assigned to {}", assignee.unwrap_or("teammate")),
        "unassign" => "Unassigned".into(),
        _ => "Done".into(),
    }
}

fn inverse_bulk_action(threads: &[String], action: &str) -> Option<ActInput> {
    let inv = match action {
        "archive" => Some("inbox"),
        "inbox" | "unsnooze" => Some("archive"),
        "trash" => Some("restore"),
        "restore" => Some("trash"),
        "spam" => Some("notSpam"),
        "notSpam" => Some("spam"),
        "star" => Some("unstar"),
        "unstar" => Some("star"),
        "read" => Some("unread"),
        "unread" => Some("read"),
        _ => None,
    }?;
    Some(ActInput {
        action: inv.to_string(),
        threads: Some(threads.to_vec()),
        ids: None,
        until: None,
        label: None,
        pattern: None,
        existing: None,
        assignee: None,
    })
}

fn inverse_action(conv: &ConversationSummary, action: &str) -> Option<ActInput> {
    let inverse = match action {
        "archive" => Some(("inbox", None)),
        "inbox" | "unsnooze" => Some(("archive", None)),
        "trash" => Some(("restore", None)),
        "restore" => Some(("trash", None)),
        "spam" => Some(("notSpam", None)),
        "notSpam" => Some(("spam", None)),
        "star" => Some(("unstar", None)),
        "unstar" => Some(("star", None)),
        "read" => Some(("unread", None)),
        "unread" => Some(("read", None)),
        "mute" => Some(("unmute", None)),
        "unmute" => Some(("mute", None)),
        "assign" => match &conv.assignee {
            Some(prev) => Some(("assign", Some(prev.clone()))),
            None => Some(("unassign", None)),
        },
        "unassign" => conv.assignee.clone().map(|prev| ("assign", Some(prev))),
        _ => None,
    }?;
    Some(ActInput {
        action: inverse.0.to_string(),
        threads: Some(vec![conv.thread_id.clone()]),
        ids: None,
        until: None,
        label: None,
        pattern: None,
        existing: None,
        assignee: inverse.1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_state_supports_full_web_parity_triage_bulk_drafts_undo_send_spam_and_quotes() {
        let store = Arc::new(Mutex::new(MailStore::open_in_memory().unwrap()));
        let mut state = DesktopState::new(store, None);
        state.seed_demo_if_empty();

        assert_eq!(state.conversations.len(), 4);
        assert_eq!(state.counts.inbox_unread, 2);
        assert_eq!(state.counts.quarantine, 1);
        assert_eq!(state.counts.drafts, 1);
        assert_eq!(state.blocked_senders.len(), 1);
        assert_eq!(state.selected_conversation().unwrap().thread_id, "demo-t1");
        assert_eq!(state.selected_thread.len(), 3);
        assert!(!state.all_messages_expanded());
        assert_eq!(state.expanded_messages.len(), 1);
        state.toggle_expand_all();
        assert!(state.all_messages_expanded());

        // Quoted reply folding separates trailing quote cleanly.
        let (main, quoted) = split_quoted_body(&state.selected_thread[2].body);
        assert!(main.contains("catch-all"));
        assert!(quoted.unwrap().contains("On Sat, Acme Support wrote:"));

        // Bulk multi-select archive + undo.
        state.toggle_checked("demo-t2");
        state.toggle_checked("demo-t3");
        assert!(state.run_bulk_action("archive"));
        assert_eq!(state.conversations.len(), 2);
        assert!(state.undo_last());
        assert_eq!(state.conversations.len(), 4);

        // Spam -> Quarantine + Not spam back to Inbox.
        state.select_index(0);
        assert!(state.run_selected_action("spam", None));
        assert_eq!(state.counts.quarantine, 2);
        assert!(state.undo_last());
        assert_eq!(state.counts.quarantine, 1);

        // Saved draft round-trip + Undo Send cancel & commit.
        assert!(state.open_saved_draft("demo-draft-1"));
        assert_eq!(
            state.compose.as_ref().unwrap().cc,
            "priya@acme.dev"
        );
        let send_id = state.begin_compose_send(5).unwrap().unwrap();
        assert!(state.pending_send.is_some());
        assert!(state.undo_pending_send());
        assert!(state.compose.is_some());
        let send_id2 = state.begin_compose_send(5).unwrap().unwrap();
        assert!(state.commit_pending_send(send_id2));
        assert_ne!(send_id, send_id2);
        assert_eq!(state.outbox_pending, 1);

        // Block & unblock sender.
        assert!(state.block_sender_pattern("noisy@example.com"));
        assert!(state.blocked_senders.contains(&"noisy@example.com".into()));
        assert!(state.unblock_sender_pattern("noisy@example.com"));
        assert!(!state.blocked_senders.contains(&"noisy@example.com".into()));

        // Persisted UI prefs including undo_send_secs.
        let prefs = UiPrefs {
            theme_key: "ocean".into(),
            dark_mode: true,
            sidebar_collapsed: true,
            undo_send_secs: 10,
        };
        state.save_ui_prefs(&prefs);
        assert_eq!(state.load_ui_prefs(), prefs);
    }
}
