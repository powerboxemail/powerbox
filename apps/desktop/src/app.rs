use std::collections::HashSet;
use std::ops::Range;
use std::time::Duration;

use gpui::{
    actions, div, hsla, prelude::*, px, rgba, ClipboardItem, Context, FocusHandle, Focusable,
    FontStyle, FontWeight, HighlightStyle, Hsla, KeyBinding, KeyDownEvent, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, Rgba, SharedString, StyledText,
    UnderlineStyle, Window, WindowControlArea,
};
use powerbox_core::auth::now_ms;
use powerbox_core::models::{ConversationSummary, Message, OutboxKind, PresenceState};
use tokio::sync::mpsc::UnboundedReceiver;

use crate::icons::{icon, logo_mark};
use crate::oauth::open_in_browser;
use crate::richtext::{
    extract_url_domain, parse_email_body, validate_safe_url, ParsedEmailBody, RichSpanKind,
};
use crate::runtime::{BackendCommand, BackendEvent, BackendHandle};
use crate::selectable::{clamp_char_boundary, word_range_at, InputCursor, TextSelection};
use crate::state::{
    open_local_path, split_quoted_body, AssignFilter, ComposeState, DesktopState, FolderTab,
    UiPrefs,
};
use crate::theme::{
    avatar_colors, format_relative, format_short_time, hue_of, initials, sanitize_display_text,
    Palette, ThemeId,
};

actions!(
    powerbox,
    [
        NextThread,
        PrevThread,
        ArchiveThread,
        TrashThread,
        ReportSpam,
        ToggleStar,
        ToggleUnread,
        ToggleMute,
        ToggleCheckSelected,
        AssignMe,
        UnassignThread,
        OpenCompose,
        OpenReply,
        ReplyAll,
        ForwardThread,
        SaveDraft,
        CloseCompose,
        SendCompose,
        FocusSearch,
        ClearSearch,
        SyncNow,
        ToggleSidebar,
        ToggleDarkMode,
        ToggleSettings,
        UndoAction,
        ToggleShortcuts,
        ExpandAll,
        ToggleSnooze,
        ToggleLabels,
        PasteText,
        CopyText,
        CutText,
        SelectAllText,
        StartGoChord,
    ]
);

pub fn bind_default_keys(cx: &mut gpui::App) {
    cx.bind_keys([
        KeyBinding::new("j", NextThread, Some("MailView")),
        KeyBinding::new("down", NextThread, Some("MailView")),
        KeyBinding::new("k", PrevThread, Some("MailView")),
        KeyBinding::new("up", PrevThread, Some("MailView")),
        KeyBinding::new("x", ToggleCheckSelected, Some("MailView")),
        KeyBinding::new("e", ArchiveThread, Some("MailView")),
        KeyBinding::new("backspace", TrashThread, Some("MailView")),
        KeyBinding::new("shift-1", ReportSpam, Some("MailView")),
        KeyBinding::new("s", ToggleStar, Some("MailView")),
        KeyBinding::new("u", ToggleUnread, Some("MailView")),
        KeyBinding::new("m", ToggleMute, Some("MailView")),
        KeyBinding::new("h", ToggleSnooze, Some("MailView")),
        KeyBinding::new("l", ToggleLabels, Some("MailView")),
        KeyBinding::new("a", AssignMe, Some("MailView")),
        KeyBinding::new("shift-a", UnassignThread, Some("MailView")),
        KeyBinding::new("c", OpenCompose, Some("MailView")),
        KeyBinding::new("r", OpenReply, Some("MailView")),
        KeyBinding::new("shift-r", ReplyAll, Some("MailView")),
        KeyBinding::new("f", ForwardThread, Some("MailView")),
        KeyBinding::new("z", UndoAction, Some("MailView")),
        KeyBinding::new("g", StartGoChord, Some("MailView")),
        KeyBinding::new("[", ToggleSidebar, Some("MailView")),
        KeyBinding::new("cmd-,", ToggleSettings, None),
        KeyBinding::new("cmd-s", SaveDraft, None),
        KeyBinding::new("cmd-shift-d", ToggleDarkMode, None),
        KeyBinding::new("shift-/", ToggleShortcuts, Some("MailView")),
        KeyBinding::new("escape", CloseCompose, None),
        KeyBinding::new("cmd-enter", SendCompose, None),
        KeyBinding::new("cmd-v", PasteText, None),
        KeyBinding::new("cmd-c", CopyText, None),
        KeyBinding::new("cmd-x", CutText, None),
        KeyBinding::new("cmd-a", SelectAllText, None),
        KeyBinding::new("/", FocusSearch, Some("MailView")),
        KeyBinding::new("cmd-k", FocusSearch, None),
        KeyBinding::new("cmd-r", SyncNow, None),
    ]);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TextTarget {
    None,
    Search,
    ConnectUrl,
    ComposeTo,
    ComposeCc,
    ComposeBcc,
    ComposeSubject,
    ComposeBody,
    NewLabel,
    NewBlockPattern,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SettingsSection {
    General,
    Domains,
    Mail,
    Server,
    Shortcuts,
}

impl SettingsSection {
    const ALL: [SettingsSection; 5] = [
        SettingsSection::General,
        SettingsSection::Domains,
        SettingsSection::Mail,
        SettingsSection::Server,
        SettingsSection::Shortcuts,
    ];

    fn label(self) -> &'static str {
        match self {
            SettingsSection::General => "General",
            SettingsSection::Domains => "Domains & addresses",
            SettingsSection::Mail => "Mail & blocked",
            SettingsSection::Server => "Server & sync",
            SettingsSection::Shortcuts => "Keyboard shortcuts",
        }
    }

    fn hint(self) -> &'static str {
        match self {
            SettingsSection::General => "Appearance, themes, Undo send",
            SettingsSection::Domains => "Connected domains and identities",
            SettingsSection::Mail => "Blocked senders and spam rules",
            SettingsSection::Server => "Cloud or self-hosted OAuth sync",
            SettingsSection::Shortcuts => "Single-key and Go-to chords",
        }
    }

    fn icon(self) -> &'static str {
        match self {
            SettingsSection::General => "icons/settings.svg",
            SettingsSection::Domains => "icons/globe.svg",
            SettingsSection::Mail => "icons/ban.svg",
            SettingsSection::Server => "icons/shield.svg",
            SettingsSection::Shortcuts => "icons/keyboard.svg",
        }
    }
}

const SEARCH_TIPS: &[(&str, &str)] = &[
    ("from:", "Sender"),
    ("to:", "Recipient"),
    ("subject:", "Subject"),
    ("\"…\"", "Exact phrase"),
    ("-word", "Exclude"),
    ("has:attachment", "With files"),
    ("is:unread", "Unread / starred"),
    ("label:", "Label"),
    ("assigned:me", "Assigned"),
    ("after:2026-01-31", "After date"),
    ("newer_than:7d", "Recent"),
    ("in:all", "Every folder"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OpenSelect {
    Scope,
    Assignee,
    ComposeFrom,
    SettingsTheme,
    SettingsUndoSend,
}

#[derive(Debug, Clone)]
enum ContextTarget {
    Conversation {
        index: usize,
        thread_id: String,
        sender: String,
        unread: bool,
        starred: bool,
        muted: bool,
        assigned_to_me: bool,
    },
    Message {
        message_id: String,
        sender: String,
        body: String,
    },
}

#[derive(Debug, Clone)]
struct ContextMenuState {
    position: Point<Pixels>,
    target: ContextTarget,
}

pub struct PowerboxApp {
    pub state: DesktopState,
    focus_handle: FocusHandle,
    active_input: TextTarget,
    input_cursor: InputCursor,
    selection: Option<TextSelection>,
    open_select: Option<(OpenSelect, Point<Pixels>)>,
    context_menu: Option<ContextMenuState>,
    pending_link: Option<String>,
    revealed_images: HashSet<String>,
    theme: ThemeId,
    dark_mode: bool,
    sidebar_collapsed: bool,
    undo_send_secs: u8,
    in_settings: bool,
    settings_section: SettingsSection,
    go_chord_active: bool,
    show_shortcuts: bool,
    show_snooze: bool,
    show_labels: bool,
    confirm_delete_forever: bool,
    new_label: String,
    new_block_pattern: String,
    connect_url: String,
    backend: BackendHandle,
}

impl PowerboxApp {
    pub fn new(
        state: DesktopState,
        backend: BackendHandle,
        mut events: UnboundedReceiver<BackendEvent>,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.spawn(async move |this, cx| {
            while let Some(ev) = events.recv().await {
                let updated = this.update(cx, |app, cx| {
                    match ev {
                        BackendEvent::Connected { server_url } => {
                            app.state.connected_server = Some(server_url);
                            app.active_input = TextTarget::None;
                        }
                        BackendEvent::Disconnected => {
                            app.state.connected_server = None;
                            app.state.presence.clear();
                            app.state.seed_demo_if_empty();
                            app.state.status = "Signed out".into();
                        }
                        BackendEvent::Synced { status } => {
                            app.state.status = status;
                            app.state.refresh_from_store();
                            app.emit_presence();
                        }
                        BackendEvent::LivePresence { thread_id, actors } => {
                            app.state.apply_live_event(
                                powerbox_core::live::LiveEvent::Presence { thread_id, actors },
                            );
                        }
                        BackendEvent::Status(msg) => {
                            app.state.status = msg;
                        }
                    }
                    cx.notify();
                });
                if updated.is_err() {
                    break;
                }
            }
        })
        .detach();

        let connect_url = std::env::var("POWERBOX_URL")
            .unwrap_or_else(|_| "https://app.powerbox.email".into());
        let prefs = state.load_ui_prefs();
        Self {
            state,
            focus_handle: cx.focus_handle(),
            active_input: TextTarget::None,
            input_cursor: InputCursor::default(),
            selection: None,
            open_select: None,
            context_menu: None,
            pending_link: None,
            revealed_images: HashSet::new(),
            theme: ThemeId::from_key(&prefs.theme_key),
            dark_mode: prefs.dark_mode,
            sidebar_collapsed: prefs.sidebar_collapsed,
            undo_send_secs: prefs.undo_send_secs,
            in_settings: false,
            settings_section: SettingsSection::General,
            go_chord_active: false,
            show_shortcuts: false,
            show_snooze: false,
            show_labels: false,
            confirm_delete_forever: false,
            new_label: String::new(),
            new_block_pattern: String::new(),
            connect_url,
            backend,
        }
    }

    fn persist_ui_prefs(&self) {
        self.state.save_ui_prefs(&UiPrefs {
            theme_key: self.theme.key().into(),
            dark_mode: self.dark_mode,
            sidebar_collapsed: self.sidebar_collapsed,
            undo_send_secs: self.undo_send_secs,
        });
    }

    fn emit_presence(&self) {
        if self.state.connected_server.is_none() {
            return;
        }
        let thread_id = self
            .state
            .selected_conversation()
            .map(|c| c.thread_id.clone());
        let state = if self
            .state
            .compose
            .as_ref()
            .and_then(|c| c.reply_to_thread.as_ref())
            .is_some()
        {
            PresenceState::Replying
        } else if thread_id.is_some() {
            PresenceState::Viewing
        } else {
            PresenceState::Idle
        };
        self.backend.send(BackendCommand::Presence {
            thread_id,
            state,
        });
    }

    fn trigger_sync(&mut self, cx: &mut Context<Self>) {
        if self.state.connected_server.is_some() {
            self.backend.send(BackendCommand::SyncNow);
            self.state.status = "Syncing…".into();
        } else {
            self.state.refresh_from_store();
            self.state.status = "Local mirror refreshed".into();
        }
        cx.notify();
    }

    fn run_and_sync(&mut self, ran: bool, cx: &mut Context<Self>) {
        self.confirm_delete_forever = false;
        if ran && self.state.connected_server.is_some() {
            self.backend.send(BackendCommand::SyncNow);
        }
        self.emit_presence();
        cx.notify();
    }

    fn trigger_send_with_undo(&mut self, cx: &mut Context<Self>) {
        let delay = self.undo_send_secs;
        match self.state.begin_compose_send(delay) {
            Ok(None) => {
                self.active_input = TextTarget::None;
                self.run_and_sync(true, cx);
            }
            Ok(Some(send_id)) => {
                self.active_input = TextTarget::None;
                cx.notify();
                cx.spawn(async move |this, cx| {
                    for remaining in (0..delay).rev() {
                        cx.background_executor()
                            .timer(Duration::from_secs(1))
                            .await;
                        let keep_going = this
                            .update(cx, |app, cx| {
                                let matches = app
                                    .state
                                    .pending_send
                                    .as_ref()
                                    .map(|p| p.id == send_id)
                                    .unwrap_or(false);
                                if !matches {
                                    return false;
                                }
                                if remaining == 0 {
                                    let committed = app.state.commit_pending_send(send_id);
                                    app.run_and_sync(committed, cx);
                                    false
                                } else {
                                    if let Some(p) = &mut app.state.pending_send {
                                        p.remaining_secs = remaining;
                                    }
                                    app.state.status = format!("Sending in {remaining}s…");
                                    cx.notify();
                                    true
                                }
                            })
                            .unwrap_or(false);
                        if !keep_going {
                            break;
                        }
                    }
                })
                .detach();
            }
            Err(_) => {
                cx.notify();
            }
        }
    }

    fn active_text_mut(&mut self) -> Option<&mut String> {
        match self.active_input {
            TextTarget::Search => Some(&mut self.state.search_query),
            TextTarget::ConnectUrl => Some(&mut self.connect_url),
            TextTarget::NewLabel => Some(&mut self.new_label),
            TextTarget::NewBlockPattern => Some(&mut self.new_block_pattern),
            TextTarget::ComposeTo => self.state.compose.as_mut().map(|c| &mut c.to),
            TextTarget::ComposeCc => self.state.compose.as_mut().map(|c| &mut c.cc),
            TextTarget::ComposeBcc => self.state.compose.as_mut().map(|c| &mut c.bcc),
            TextTarget::ComposeSubject => self.state.compose.as_mut().map(|c| &mut c.subject),
            TextTarget::ComposeBody => self.state.compose.as_mut().map(|c| &mut c.body),
            TextTarget::None => None,
        }
    }

    fn active_text_str(&self) -> Option<&str> {
        match self.active_input {
            TextTarget::Search => Some(self.state.search_query.as_str()),
            TextTarget::ConnectUrl => Some(self.connect_url.as_str()),
            TextTarget::NewLabel => Some(self.new_label.as_str()),
            TextTarget::NewBlockPattern => Some(self.new_block_pattern.as_str()),
            TextTarget::ComposeTo => self.state.compose.as_ref().map(|c| c.to.as_str()),
            TextTarget::ComposeCc => self.state.compose.as_ref().map(|c| c.cc.as_str()),
            TextTarget::ComposeBcc => self.state.compose.as_ref().map(|c| c.bcc.as_str()),
            TextTarget::ComposeSubject => self.state.compose.as_ref().map(|c| c.subject.as_str()),
            TextTarget::ComposeBody => self.state.compose.as_ref().map(|c| c.body.as_str()),
            TextTarget::None => None,
        }
    }

    fn focus_input(&mut self, target: TextTarget) {
        self.active_input = target;
        let len = self.active_text_str().map(str::len).unwrap_or(0);
        self.input_cursor = InputCursor {
            anchor: len,
            head: len,
            dragging: false,
        };
    }

    fn edit_active_text<R>(
        &mut self,
        f: impl FnOnce(&mut String, &mut InputCursor) -> R,
    ) -> Option<R> {
        if self.active_input == TextTarget::Search {
            let mut q = self.state.search_query.clone();
            let res = f(&mut q, &mut self.input_cursor);
            if q != self.state.search_query {
                self.state.set_search_query(q);
            }
            return Some(res);
        }
        let mut cursor = self.input_cursor;
        let res = self.active_text_mut().map(|buf| f(buf, &mut cursor));
        self.input_cursor = cursor;
        res
    }

    fn paste_from_clipboard(&mut self, cx: &mut Context<Self>) {
        let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) else {
            return;
        };
        if self.active_input == TextTarget::None {
            return;
        }
        let cleaned = if self.active_input == TextTarget::ComposeBody {
            text.replace('\r', "")
        } else {
            text.replace(['\r', '\n'], " ")
        };
        self.edit_active_text(|buf, cursor| cursor.insert_str(buf, &cleaned));
        cx.notify();
    }

    fn cut_active_text(&mut self, cx: &mut Context<Self>) {
        if self.active_input == TextTarget::None {
            return;
        }
        let cut = self
            .edit_active_text(|buf, cursor| cursor.cut(buf))
            .flatten();
        if let Some(text) = cut {
            cx.write_to_clipboard(ClipboardItem::new_string(text));
            self.state.status = "Cut to clipboard".into();
            cx.notify();
        }
    }

    fn copy_active_or_subject(&mut self, cx: &mut Context<Self>) {
        if let Some(sel) = self.selection.as_ref().and_then(TextSelection::selected_str) {
            cx.write_to_clipboard(ClipboardItem::new_string(sel.to_string()));
            self.state.status = "Copied selected text".into();
            cx.notify();
            return;
        }
        if let Some(buf) = self.active_text_str() {
            let selected = self
                .input_cursor
                .selected_str(buf)
                .map(ToString::to_string)
                .unwrap_or_else(|| buf.to_string());
            if !selected.is_empty() {
                cx.write_to_clipboard(ClipboardItem::new_string(selected));
                self.state.status = "Copied to clipboard".into();
                cx.notify();
            }
            return;
        }
        if let Some(subj) = self
            .state
            .selected_conversation()
            .map(|c| c.subject.clone())
            && !subj.is_empty()
        {
            cx.write_to_clipboard(ClipboardItem::new_string(subj));
            self.state.status = "Copied subject".into();
            cx.notify();
        }
    }

    fn select_all_active(&mut self, cx: &mut Context<Self>) {
        if self.active_input != TextTarget::None {
            let len = self.active_text_str().map(str::len).unwrap_or(0);
            self.input_cursor.anchor = 0;
            self.input_cursor.head = len;
            self.input_cursor.dragging = false;
            cx.notify();
            return;
        }
        if let Some(sel) = &mut self.selection {
            sel.anchor = 0;
            sel.head = sel.text.len();
            sel.dragging = false;
            cx.notify();
            return;
        }
        if let Some(latest) = self.state.selected_thread.last() {
            let clean = sanitize_display_text(&latest.body);
            let (main, _) = split_quoted_body(&clean);
            let parsed = parse_email_body(&main);
            let len = parsed.text.len();
            self.selection = Some(TextSelection {
                block_id: format!("body-{}", latest.id),
                text: parsed.text,
                anchor: 0,
                head: len,
                dragging: false,
            });
            cx.notify();
        }
    }

    fn navigate_folder(&mut self, folder: FolderTab, cx: &mut Context<Self>) {
        self.in_settings = false;
        self.active_input = TextTarget::None;
        self.show_snooze = false;
        self.show_labels = false;
        self.confirm_delete_forever = false;
        self.state.set_folder(folder);
        self.emit_presence();
        cx.notify();
    }

    fn handle_key_down(
        &mut self,
        event: &KeyDownEvent,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // Gmail-style `g` go-to chord (`g i`, `g s`, `g t`, `g d`, `g o`, `g q`, `g a`, `g ,`).
        if self.go_chord_active && self.active_input == TextTarget::None {
            self.go_chord_active = false;
            match event.keystroke.key.as_str() {
                "i" => self.navigate_folder(FolderTab::Inbox, cx),
                "s" => self.navigate_folder(FolderTab::Starred, cx),
                "b" => self.navigate_folder(FolderTab::Snoozed, cx),
                "t" => self.navigate_folder(FolderTab::Sent, cx),
                "d" => self.navigate_folder(FolderTab::Drafts, cx),
                "o" => self.navigate_folder(FolderTab::Outbox, cx),
                "q" => self.navigate_folder(FolderTab::Quarantine, cx),
                "a" => self.navigate_folder(FolderTab::Archive, cx),
                "," => {
                    self.in_settings = true;
                    cx.notify();
                }
                _ => cx.notify(),
            }
            return;
        }

        if self.active_input == TextTarget::None {
            return;
        }
        if event.keystroke.key == "escape" {
            self.active_input = TextTarget::None;
            self.show_shortcuts = false;
            self.show_snooze = false;
            self.show_labels = false;
            self.confirm_delete_forever = false;
            cx.notify();
            return;
        }
        if event.keystroke.key == "enter" && self.active_input == TextTarget::ConnectUrl {
            let url = self.connect_url.trim().to_string();
            if !url.is_empty() {
                self.backend
                    .send(BackendCommand::ConnectBrowser { server_url: url });
                self.active_input = TextTarget::None;
            }
            cx.notify();
            return;
        }
        if event.keystroke.key == "enter" && self.active_input == TextTarget::NewLabel {
            let label = std::mem::take(&mut self.new_label);
            let ran = self.state.add_label_selected(&label);
            self.run_and_sync(ran, cx);
            return;
        }
        if event.keystroke.key == "enter" && self.active_input == TextTarget::NewBlockPattern {
            let pat = std::mem::take(&mut self.new_block_pattern);
            let ran = self.state.block_sender_pattern(&pat);
            self.run_and_sync(ran, cx);
            return;
        }
        if event.keystroke.key == "enter" && self.active_input == TextTarget::Search {
            self.active_input = TextTarget::None;
            cx.notify();
            return;
        }
        if event.keystroke.key == "tab" {
            let show_cc = self
                .state
                .compose
                .as_ref()
                .map(|c| c.show_cc_bcc)
                .unwrap_or(false);
            let next = match self.active_input {
                TextTarget::ComposeTo => {
                    if show_cc {
                        TextTarget::ComposeCc
                    } else {
                        TextTarget::ComposeSubject
                    }
                }
                TextTarget::ComposeCc => TextTarget::ComposeBcc,
                TextTarget::ComposeBcc => TextTarget::ComposeSubject,
                TextTarget::ComposeSubject => TextTarget::ComposeBody,
                other => other,
            };
            self.focus_input(next);
            cx.notify();
            return;
        }
        let mods = event.keystroke.modifiers;
        match event.keystroke.key.as_str() {
            "left" => {
                self.edit_active_text(|buf, cursor| {
                    cursor.move_left(buf, mods.alt, mods.platform, mods.shift);
                });
                cx.notify();
                return;
            }
            "right" => {
                self.edit_active_text(|buf, cursor| {
                    cursor.move_right(buf, mods.alt, mods.platform, mods.shift);
                });
                cx.notify();
                return;
            }
            "home" => {
                self.edit_active_text(|buf, cursor| {
                    cursor.move_left(buf, false, true, mods.shift);
                });
                cx.notify();
                return;
            }
            "end" => {
                self.edit_active_text(|buf, cursor| {
                    cursor.move_right(buf, false, true, mods.shift);
                });
                cx.notify();
                return;
            }
            "up" if self.active_input == TextTarget::ComposeBody => {
                self.edit_active_text(|buf, cursor| {
                    cursor.move_vertical(buf, true, mods.shift);
                });
                cx.notify();
                return;
            }
            "down" if self.active_input == TextTarget::ComposeBody => {
                self.edit_active_text(|buf, cursor| {
                    cursor.move_vertical(buf, false, mods.shift);
                });
                cx.notify();
                return;
            }
            "backspace" => {
                self.edit_active_text(|buf, cursor| {
                    cursor.backspace(buf, mods.alt, mods.platform);
                });
                cx.notify();
                return;
            }
            "delete" => {
                self.edit_active_text(|buf, cursor| {
                    cursor.delete_forward(buf, mods.alt);
                });
                cx.notify();
                return;
            }
            "enter" if self.active_input == TextTarget::ComposeBody => {
                self.edit_active_text(|buf, cursor| cursor.insert_str(buf, "\n"));
                cx.notify();
                return;
            }
            _ => {}
        }
        if !mods.platform
            && !mods.control
            && let Some(ch) = event.keystroke.key_char.as_deref()
        {
            self.edit_active_text(|buf, cursor| cursor.insert_str(buf, ch));
            cx.notify();
        }
    }

    fn render_sidebar(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let collapsed = self.sidebar_collapsed;
        let active_folder = self.state.folder;
        let active_scope = self.state.scope.clone();
        let in_settings = self.in_settings;
        let query_ms = format!("{:.2}ms", self.state.last_query_us as f64 / 1000.0);
        let connected_host = self
            .state
            .connected_server
            .as_deref()
            .and_then(|u| url::Url::parse(u).ok())
            .and_then(|u| u.host_str().map(ToString::to_string));

        let width = if collapsed { 84.0 } else { 256.0 };

        div()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .w(px(width))
            .h_full()
            .bg(p.side)
            .border_r_1()
            .border_color(p.border)
            // Unified frameless macOS titlebar strip sitting cleanly beside the traffic lights
            .child(if collapsed {
                div()
                    .window_control_area(WindowControlArea::Drag)
                    .flex()
                    .flex_col()
                    .items_center()
                    .pt(px(46.0))
                    .pb(px(10.0))
                    .gap(px(10.0))
                    .child(logo_mark(22.0, p.logo))
                    .child(
                        div()
                            .id("toggle-sidebar-btn")
                            .flex()
                            .items_center()
                            .justify_center()
                            .size(px(30.0))
                            .rounded(px(8.0))
                            .cursor_pointer()
                            .hover(move |s| s.bg(p.hover))
                            .child(icon("icons/panel-left.svg", 15.0, p.text_2))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.sidebar_collapsed = !this.sidebar_collapsed;
                                this.persist_ui_prefs();
                                cx.notify();
                            })),
                    )
                    .into_any_element()
            } else {
                div()
                    .window_control_area(WindowControlArea::Drag)
                    .flex()
                    .items_center()
                    .justify_between()
                    .h(px(48.0))
                    .pl(px(76.0))
                    .pr(px(12.0))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .child(
                                div()
                                    .id("toggle-sidebar-btn")
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .size(px(26.0))
                                    .rounded(px(7.0))
                                    .cursor_pointer()
                                    .hover(move |s| s.bg(p.hover))
                                    .child(icon("icons/panel-left.svg", 15.0, p.text_2))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.sidebar_collapsed = !this.sidebar_collapsed;
                                        this.persist_ui_prefs();
                                        cx.notify();
                                    })),
                            )
                            .child(logo_mark(20.0, p.logo))
                            .child(
                                div()
                                    .text_size(px(15.5))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(p.text)
                                    .child("powerbox"),
                            ),
                    )
                    .into_any_element()
            })
            // Sidebar body
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .flex()
                    .flex_col()
                    .px(px(if collapsed { 10.0 } else { 14.0 }))
                    .pb(px(12.0))
                    .gap(px(10.0))
                    // Primary Compose CTA
                    .child(
                        div()
                            .id("compose-btn")
                            .flex()
                            .items_center()
                            .justify_center()
                            .gap(px(8.0))
                            .h(px(40.0))
                            .w_full()
                            .rounded(px(13.0))
                            .bg(p.accent)
                            .hover(move |s| s.bg(p.accent_hover))
                            .text_color(p.on_accent)
                            .text_size(px(13.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .cursor_pointer()
                            .child(icon("icons/pencil.svg", 15.0, p.on_accent))
                            .when(!collapsed, |el| el.child("Compose"))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.in_settings = false;
                                this.state.open_compose();
                                this.active_input = TextTarget::ComposeTo;
                                cx.notify();
                            })),
                    )
                    // Scrollable Nav: Primary Folders + More Folders + Inboxes
                    .child(
                        div()
                            .id("sidebar-nav-scroll")
                            .flex_1()
                            .min_h_0()
                            .overflow_y_scroll()
                            .flex()
                            .flex_col()
                            .gap(px(2.0))
                            .children(FolderTab::PRIMARY.into_iter().map(|tab| {
                                let selected = !in_settings && tab == active_folder;
                                self.render_folder_item(tab, selected, collapsed, p, cx)
                            }))
                            .when(!collapsed, |el| {
                                el.child(
                                    div()
                                        .px(px(10.0))
                                        .pt(px(10.0))
                                        .pb(px(3.0))
                                        .text_size(px(10.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(p.text_3)
                                        .child("MORE"),
                                )
                            })
                            .children(FolderTab::MORE.into_iter().map(|tab| {
                                let selected = !in_settings && tab == active_folder;
                                self.render_folder_item(tab, selected, collapsed, p, cx)
                            }))
                            .when(!collapsed, |el| {
                                let all_selected = !in_settings && active_scope.is_none();
                                let total_unread = self.state.unread_for_scope(None);
                                el.child(
                                    div()
                                        .flex()
                                        .flex_col()
                                        .gap(px(2.0))
                                        .pt(px(10.0))
                                        .mt(px(6.0))
                                        .border_t_1()
                                        .border_color(p.border)
                                        .child(
                                            div()
                                                .px(px(10.0))
                                                .pb(px(3.0))
                                                .text_size(px(10.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(p.text_3)
                                                .child("INBOXES"),
                                        )
                                        .child(
                                            div()
                                                .id("scope-all")
                                                .flex()
                                                .items_center()
                                                .justify_between()
                                                .h(px(30.0))
                                                .px(px(10.0))
                                                .rounded(px(9.0))
                                                .cursor_pointer()
                                                .bg(if all_selected { p.soft } else { p.side })
                                                .hover(move |s| {
                                                    if all_selected {
                                                        s.bg(p.soft)
                                                    } else {
                                                        s.bg(p.hover)
                                                    }
                                                })
                                                .child(
                                                    div()
                                                        .flex()
                                                        .items_center()
                                                        .gap(px(8.0))
                                                        .child(icon(
                                                            "icons/globe.svg",
                                                            14.0,
                                                            if all_selected {
                                                                p.accent_text
                                                            } else {
                                                                p.text_3
                                                            },
                                                        ))
                                                        .child(
                                                            div()
                                                                .text_size(px(13.0))
                                                                .font_weight(if all_selected {
                                                                    FontWeight::SEMIBOLD
                                                                } else {
                                                                    FontWeight::MEDIUM
                                                                })
                                                                .text_color(if all_selected {
                                                                    p.accent_text
                                                                } else {
                                                                    p.text_2
                                                                })
                                                                .child("All inboxes"),
                                                        ),
                                                )
                                                .when(total_unread > 0, |row| {
                                                    row.child(
                                                        div()
                                                            .text_size(px(11.0))
                                                            .font_weight(FontWeight::SEMIBOLD)
                                                            .text_color(if all_selected {
                                                                p.accent_text
                                                            } else {
                                                                p.text_3
                                                            })
                                                            .child(total_unread.to_string()),
                                                    )
                                                })
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.in_settings = false;
                                                    this.state.set_scope(None);
                                                    this.emit_presence();
                                                    cx.notify();
                                                })),
                                        )
                                        .children(self.state.domains.iter().map(|d| {
                                            let scope_val = format!("@{}", d.name);
                                            let is_selected = !in_settings
                                                && active_scope.as_deref()
                                                    == Some(scope_val.as_str());
                                            let domain_unread =
                                                self.state.unread_for_scope(Some(&scope_val));
                                            let dot_color = hsla(hue_of(&d.name), 0.65, 0.52, 1.0);
                                            let domain_addrs: Vec<_> = self
                                                .state
                                                .addresses
                                                .iter()
                                                .filter(|a| {
                                                    a.address
                                                        .to_ascii_lowercase()
                                                        .ends_with(&scope_val.to_ascii_lowercase())
                                                })
                                                .cloned()
                                                .collect();
                                            let show_children = domain_addrs.len() > 1;

                                            div()
                                                .flex()
                                                .flex_col()
                                                .gap(px(1.0))
                                                .child(
                                                    div()
                                                        .id(SharedString::from(format!(
                                                            "domain-{}",
                                                            d.name
                                                        )))
                                                        .flex()
                                                        .items_center()
                                                        .justify_between()
                                                        .h(px(29.0))
                                                        .px(px(10.0))
                                                        .rounded(px(9.0))
                                                        .cursor_pointer()
                                                        .bg(if is_selected {
                                                            p.soft
                                                        } else {
                                                            p.side
                                                        })
                                                        .hover(move |s| {
                                                            if is_selected {
                                                                s.bg(p.soft)
                                                            } else {
                                                                s.bg(p.hover)
                                                            }
                                                        })
                                                        .child(
                                                            div()
                                                                .flex()
                                                                .items_center()
                                                                .gap(px(8.0))
                                                                .min_w_0()
                                                                .child(
                                                                    div()
                                                                        .size(px(8.0))
                                                                        .rounded_full()
                                                                        .flex_shrink_0()
                                                                        .bg(dot_color),
                                                                )
                                                                .child(
                                                                    div()
                                                                        .text_size(px(13.0))
                                                                        .font_weight(
                                                                            if is_selected {
                                                                                FontWeight::SEMIBOLD
                                                                            } else {
                                                                                FontWeight::MEDIUM
                                                                            },
                                                                        )
                                                                        .text_color(
                                                                            if is_selected {
                                                                                p.accent_text
                                                                            } else {
                                                                                p.text
                                                                            },
                                                                        )
                                                                        .truncate()
                                                                        .child(d.name.clone()),
                                                                ),
                                                        )
                                                        .when(domain_unread > 0, |row| {
                                                            row.child(
                                                                div()
                                                                    .text_size(px(11.0))
                                                                    .font_weight(
                                                                        FontWeight::SEMIBOLD,
                                                                    )
                                                                    .text_color(if is_selected {
                                                                        p.accent_text
                                                                    } else {
                                                                        p.text_3
                                                                    })
                                                                    .child(
                                                                        domain_unread.to_string(),
                                                                    ),
                                                            )
                                                        })
                                                        .on_click(cx.listener(
                                                            move |this, _, _, cx| {
                                                                this.in_settings = false;
                                                                this.state.set_scope(Some(
                                                                    scope_val.clone(),
                                                                ));
                                                                this.emit_presence();
                                                                cx.notify();
                                                            },
                                                        )),
                                                )
                                                .when(show_children, |group| {
                                                    group.children(domain_addrs.into_iter().map(
                                                        |addr| {
                                                            let addr_val = addr.address.clone();
                                                            let addr_selected = !in_settings
                                                                && active_scope.as_deref()
                                                                    == Some(addr_val.as_str());
                                                            let addr_unread = self
                                                                .state
                                                                .unread_for_scope(Some(&addr_val));
                                                            let local = addr_val
                                                                .split('@')
                                                                .next()
                                                                .unwrap_or(&addr_val)
                                                                .to_string();
                                                            div()
                                                                .id(SharedString::from(format!(
                                                                    "addr-{addr_val}"
                                                                )))
                                                                .flex()
                                                                .items_center()
                                                                .justify_between()
                                                                .h(px(25.0))
                                                                .pl(px(26.0))
                                                                .pr(px(10.0))
                                                                .rounded(px(8.0))
                                                                .cursor_pointer()
                                                                .bg(if addr_selected {
                                                                    p.soft
                                                                } else {
                                                                    p.side
                                                                })
                                                                .hover(move |s| {
                                                                    if addr_selected {
                                                                        s.bg(p.soft)
                                                                    } else {
                                                                        s.bg(p.hover)
                                                                    }
                                                                })
                                                                .child(
                                                                    div()
                                                                        .text_size(px(12.5))
                                                                        .font_weight(
                                                                            if addr_selected {
                                                                                FontWeight::SEMIBOLD
                                                                            } else {
                                                                                FontWeight::NORMAL
                                                                            },
                                                                        )
                                                                        .text_color(
                                                                            if addr_selected {
                                                                                p.accent_text
                                                                            } else {
                                                                                p.text_3
                                                                            },
                                                                        )
                                                                        .truncate()
                                                                        .child(format!("{local}@")),
                                                                )
                                                                .when(addr_unread > 0, |row| {
                                                                    row.child(
                                                                        div()
                                                                            .text_size(px(11.0))
                                                                            .font_weight(
                                                                                FontWeight::SEMIBOLD,
                                                                            )
                                                                            .text_color(
                                                                                p.accent_text,
                                                                            )
                                                                            .child(
                                                                                addr_unread
                                                                                    .to_string(),
                                                                            ),
                                                                    )
                                                                })
                                                                .on_click(cx.listener(
                                                                    move |this, _, _, cx| {
                                                                        this.in_settings = false;
                                                                        this.state.set_scope(Some(
                                                                            addr_val.clone(),
                                                                        ));
                                                                        this.emit_presence();
                                                                        cx.notify();
                                                                    },
                                                                ))
                                                        },
                                                    ))
                                                })
                                        })),
                                )
                            }),
                    )
                    // Footer: Settings button + Account + Server Connection
                    .child(
                        div()
                            .pt(px(8.0))
                            .border_t_1()
                            .border_color(p.border)
                            .flex()
                            .flex_col()
                            .gap(px(6.0))
                            .child(
                                div()
                                    .id("nav-settings")
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .h(px(34.0))
                                    .px(px(if collapsed { 0.0 } else { 10.0 }))
                                    .rounded(px(10.0))
                                    .cursor_pointer()
                                    .bg(if in_settings { p.soft } else { p.side })
                                    .hover(move |s| {
                                        if in_settings {
                                            s.bg(p.soft)
                                        } else {
                                            s.bg(p.hover)
                                        }
                                    })
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .when(collapsed, |el| el.w_full())
                                            .gap(px(10.0))
                                            .child(icon(
                                                "icons/settings.svg",
                                                15.0,
                                                if in_settings {
                                                    p.accent_text
                                                } else {
                                                    p.text_2
                                                },
                                            ))
                                            .when(!collapsed, |el| {
                                                el.child(
                                                    div()
                                                        .text_size(px(13.5))
                                                        .font_weight(if in_settings {
                                                            FontWeight::SEMIBOLD
                                                        } else {
                                                            FontWeight::MEDIUM
                                                        })
                                                        .text_color(if in_settings {
                                                            p.accent_text
                                                        } else {
                                                            p.text_2
                                                        })
                                                        .child("Settings"),
                                                )
                                            }),
                                    )
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.in_settings = !this.in_settings;
                                        this.active_input = TextTarget::None;
                                        cx.notify();
                                    })),
                            )
                            .child(if collapsed {
                                div()
                                    .flex()
                                    .flex_col()
                                    .items_center()
                                    .gap(px(6.0))
                                    .child(avatar_circle(&self.state.actor_email, 30.0, p.dark))
                                    .into_any_element()
                            } else {
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .gap(px(6.0))
                                    .px(px(4.0))
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(8.0))
                                            .min_w_0()
                                            .child(avatar_circle(
                                                &self.state.actor_email,
                                                26.0,
                                                p.dark,
                                            ))
                                            .child(
                                                div()
                                                    .flex()
                                                    .flex_col()
                                                    .min_w_0()
                                                    .child(
                                                        div()
                                                            .text_size(px(12.0))
                                                            .font_weight(FontWeight::MEDIUM)
                                                            .text_color(p.text)
                                                            .truncate()
                                                            .child(sanitize_display_text(
                                                                &self.state.actor_email,
                                                            )),
                                                    )
                                                    .child(
                                                        div()
                                                            .text_size(px(10.5))
                                                            .text_color(p.text_3)
                                                            .truncate()
                                                            .child(
                                                                connected_host
                                                                    .map(|h| format!("● {h}"))
                                                                    .unwrap_or_else(|| {
                                                                        format!(
                                                                            "FTS5 {query_ms} · preview"
                                                                        )
                                                                    }),
                                                            ),
                                                    ),
                                            ),
                                    )
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(2.0))
                                            .flex_shrink_0()
                                            .child(
                                                div()
                                                    .id("dark-mode-btn")
                                                    .flex()
                                                    .items_center()
                                                    .justify_center()
                                                    .size(px(26.0))
                                                    .rounded(px(7.0))
                                                    .cursor_pointer()
                                                    .hover(move |s| s.bg(p.hover))
                                                    .child(icon(
                                                        if self.dark_mode {
                                                            "icons/sun.svg"
                                                        } else {
                                                            "icons/moon.svg"
                                                        },
                                                        14.0,
                                                        p.text_2,
                                                    ))
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.dark_mode = !this.dark_mode;
                                                        this.persist_ui_prefs();
                                                        cx.notify();
                                                    })),
                                            )
                                            .child(
                                                div()
                                                    .id("shortcuts-btn")
                                                    .flex()
                                                    .items_center()
                                                    .justify_center()
                                                    .size(px(26.0))
                                                    .rounded(px(7.0))
                                                    .cursor_pointer()
                                                    .hover(move |s| s.bg(p.hover))
                                                    .child(icon(
                                                        "icons/keyboard.svg",
                                                        14.0,
                                                        p.text_2,
                                                    ))
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.show_shortcuts = !this.show_shortcuts;
                                                        cx.notify();
                                                    })),
                                            ),
                                    )
                                    .into_any_element()
                            }),
                    ),
            )
    }

    fn render_folder_item(
        &self,
        tab: FolderTab,
        selected: bool,
        collapsed: bool,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let badge = self.state.folder_badge(tab);
        let icon_color = if selected { p.accent_text } else { p.text_2 };
        div()
            .id(SharedString::from(format!("folder-{}", tab.key())))
            .flex()
            .items_center()
            .justify_between()
            .h(px(33.0))
            .px(px(if collapsed { 0.0 } else { 10.0 }))
            .rounded(px(10.0))
            .cursor_pointer()
            .bg(if selected { p.soft } else { p.side })
            .hover(move |s| {
                if selected {
                    s.bg(p.soft)
                } else {
                    s.bg(p.hover)
                }
            })
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(collapsed, |el| el.w_full())
                    .gap(px(10.0))
                    .child(icon(tab.icon(), 15.0, icon_color))
                    .when(!collapsed, |el| {
                        el.child(
                            div()
                                .text_size(px(13.5))
                                .font_weight(if selected {
                                    FontWeight::SEMIBOLD
                                } else {
                                    FontWeight::MEDIUM
                                })
                                .text_color(if selected { p.accent_text } else { p.text_2 })
                                .child(tab.label()),
                        )
                    }),
            )
            .when(!collapsed && badge > 0, |el| {
                el.child(
                    div()
                        .px(px(7.0))
                        .py(px(1.5))
                        .rounded_full()
                        .bg(if selected { p.accent } else { p.surface_2 })
                        .text_size(px(11.0))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(if selected { p.on_accent } else { p.text_2 })
                        .child(badge.to_string()),
                )
            })
            .on_click(cx.listener(move |this, _, _, cx| {
                this.navigate_folder(tab, cx);
            }))
    }

    fn render_list_pane(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let now = now_ms();
        let search_focused = self.active_input == TextTarget::Search;
        let has_query = !self.state.search_query.is_empty();
        let multi_address = self.state.addresses.len() > 1;
        let folder_unread = self.state.folder_badge(self.state.folder);
        let checked_count = self.state.checked_threads.len();
        let all_checked =
            !self.state.conversations.is_empty() && checked_count == self.state.conversations.len();
        let scope_label = self
            .state
            .scope
            .as_deref()
            .map(|s| s.trim_start_matches('@').to_string());

        div()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .w(px(392.0))
            .h_full()
            .bg(p.surface)
            .border_r_1()
            .border_color(p.border)
            // Seamless top header aligned with frameless window chrome
            .child(
                div()
                    .window_control_area(WindowControlArea::Drag)
                    .flex()
                    .items_center()
                    .justify_between()
                    .h(px(48.0))
                    .px(px(14.0))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .min_w_0()
                            .when(
                                !matches!(self.state.folder, FolderTab::Drafts | FolderTab::Outbox)
                                    && !self.state.conversations.is_empty(),
                                |el| {
                                    el.child(
                                        div()
                                            .id("select-all-box")
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .size(px(17.0))
                                            .rounded(px(5.0))
                                            .border_1()
                                            .border_color(if all_checked || checked_count > 0 {
                                                p.accent
                                            } else {
                                                p.border_strong
                                            })
                                            .bg(if all_checked { p.accent } else { p.surface })
                                            .cursor_pointer()
                                            .when(all_checked, |box_el| {
                                                box_el.child(icon(
                                                    "icons/check.svg",
                                                    11.0,
                                                    p.on_accent,
                                                ))
                                            })
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.state.toggle_select_all();
                                                cx.notify();
                                            })),
                                    )
                                },
                            )
                            .child(
                                div()
                                    .text_size(px(19.0))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(p.text)
                                    .child(self.state.folder.label()),
                            )
                            .when(folder_unread > 0, |el| {
                                el.child(
                                    div()
                                        .px(px(7.5))
                                        .py(px(1.5))
                                        .rounded_full()
                                        .bg(p.soft)
                                        .text_size(px(11.0))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(p.accent_text)
                                        .child(format!("{folder_unread}")),
                                )
                            })
                            .child(
                                select_trigger(
                                    "scope-select-trigger",
                                    scope_label.as_deref().unwrap_or("All inboxes"),
                                    self.is_select_open(OpenSelect::Scope),
                                    p,
                                    cx.listener(|this, ev, _, cx| {
                                        this.toggle_select(OpenSelect::Scope, ev, cx);
                                    }),
                                ),
                            ),
                    )
                    .child(
                        div()
                            .id("sync-btn")
                            .flex()
                            .items_center()
                            .justify_center()
                            .size(px(30.0))
                            .rounded(px(9.0))
                            .cursor_pointer()
                            .hover(move |s| s.bg(p.hover))
                            .child(icon("icons/refresh.svg", 15.0, p.text_2))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.trigger_sync(cx);
                            })),
                    ),
            )
            // Search & Bulk Action / Segmented Filter Strip
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(9.0))
                    .px(px(14.0))
                    .pb(px(11.0))
                    .border_b_1()
                    .border_color(p.border)
                    // Pill search input matching Web
                    .child(
                        div()
                            .id("search-box")
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .h(px(35.0))
                            .px(px(12.0))
                            .rounded_full()
                            .border_1()
                            .border_color(if search_focused { p.accent } else { p.border })
                            .bg(if search_focused { p.surface } else { p.surface_2 })
                            .cursor_text()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.focus_input(TextTarget::Search);
                                cx.notify();
                            }))
                            .child(icon(
                                "icons/search.svg",
                                14.0,
                                if search_focused {
                                    p.accent_text
                                } else {
                                    p.text_3
                                },
                            ))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_size(px(13.0))
                                    .truncate()
                                    .child(self.render_editable_field(
                                        "search-input-text",
                                        TextTarget::Search,
                                        &self.state.search_query,
                                        if search_focused {
                                            "Search mail, from:, label:, is:unread…"
                                        } else {
                                            "Search mail"
                                        },
                                        p,
                                        cx,
                                    )),
                            )
                            .child(if has_query {
                                div()
                                    .id("clear-search-btn")
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .size(px(20.0))
                                    .rounded_full()
                                    .cursor_pointer()
                                    .hover(move |s| s.bg(p.hover))
                                    .child(icon("icons/x.svg", 12.0, p.text_2))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.state.set_search_query(String::new());
                                        this.active_input = TextTarget::None;
                                        cx.notify();
                                    }))
                                    .into_any_element()
                            } else {
                                div()
                                    .px(px(6.0))
                                    .py(px(1.5))
                                    .rounded(px(5.0))
                                    .bg(p.surface)
                                    .border_1()
                                    .border_color(p.border)
                                    .text_size(px(10.5))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(p.text_3)
                                    .child("/")
                                    .into_any_element()
                            }),
                    )
                    // All 12 Web search tips when focused & empty
                    .when(search_focused && !has_query, |el| {
                        el.child(
                            div()
                                .p(px(8.0))
                                .rounded(px(12.0))
                                .bg(p.side)
                                .border_1()
                                .border_color(p.border)
                                .flex()
                                .flex_wrap()
                                .gap(px(5.0))
                                .children(SEARCH_TIPS.iter().map(|&(op, desc)| {
                                    div()
                                        .id(SharedString::from(format!("op-{op}")))
                                        .flex()
                                        .items_center()
                                        .gap(px(4.0))
                                        .px(px(7.0))
                                        .py(px(3.0))
                                        .rounded(px(7.0))
                                        .bg(p.surface)
                                        .border_1()
                                        .border_color(p.border)
                                        .hover(move |s| s.bg(p.soft))
                                        .cursor_pointer()
                                        .child(
                                            div()
                                                .text_size(px(11.0))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(p.accent_text)
                                                .child(op),
                                        )
                                        .child(
                                            div()
                                                .text_size(px(10.5))
                                                .text_color(p.text_3)
                                                .child(desc),
                                        )
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            let token = if op.starts_with('"') {
                                                "\"\"".to_string()
                                            } else {
                                                op.to_string()
                                            };
                                            this.state.set_search_query(token);
                                            cx.notify();
                                        }))
                                })),
                        )
                    })
                    // Bulk Action Bar (when >=1 checked) OR Assignment Segmented Control
                    .child(if checked_count > 0 {
                        let is_trash = self.state.folder == FolderTab::Trash;
                        let is_quarantine = self.state.folder == FolderTab::Quarantine;
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .px(px(8.0))
                            .py(px(4.0))
                            .rounded(px(10.0))
                            .bg(p.soft)
                            .child(
                                div()
                                    .text_size(px(12.0))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(p.accent_text)
                                    .child(format!("{checked_count} selected")),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(3.0))
                                    .when(is_trash, |row| {
                                        row.child(bulk_icon_btn(
                                            "bulk-restore",
                                            "icons/rotate-ccw.svg",
                                            p,
                                            cx.listener(|this, _, _, cx| {
                                                let ran = this.state.run_bulk_action("restore");
                                                this.run_and_sync(ran, cx);
                                            }),
                                        ))
                                    })
                                    .when(is_quarantine, |row| {
                                        row.child(bulk_icon_btn(
                                            "bulk-not-spam",
                                            "icons/rotate-ccw.svg",
                                            p,
                                            cx.listener(|this, _, _, cx| {
                                                let ran = this.state.run_bulk_action("notSpam");
                                                this.run_and_sync(ran, cx);
                                            }),
                                        ))
                                    })
                                    .when(!is_trash && !is_quarantine, |row| {
                                        row.child(bulk_icon_btn(
                                            "bulk-archive",
                                            "icons/archive.svg",
                                            p,
                                            cx.listener(|this, _, _, cx| {
                                                let ran = this.state.run_bulk_action("archive");
                                                this.run_and_sync(ran, cx);
                                            }),
                                        ))
                                        .child(bulk_icon_btn(
                                            "bulk-trash",
                                            "icons/trash.svg",
                                            p,
                                            cx.listener(|this, _, _, cx| {
                                                let ran = this.state.run_bulk_action("trash");
                                                this.run_and_sync(ran, cx);
                                            }),
                                        ))
                                    })
                                    .child(bulk_icon_btn(
                                        "bulk-read",
                                        "icons/mail-open.svg",
                                        p,
                                        cx.listener(|this, _, _, cx| {
                                            let ran = this.state.run_bulk_action("read");
                                            this.run_and_sync(ran, cx);
                                        }),
                                    ))
                                    .child(bulk_icon_btn(
                                        "bulk-star",
                                        "icons/star.svg",
                                        p,
                                        cx.listener(|this, _, _, cx| {
                                            let ran = this.state.run_bulk_action("star");
                                            this.run_and_sync(ran, cx);
                                        }),
                                    ))
                                    .child(bulk_icon_btn(
                                        "bulk-clear",
                                        "icons/x.svg",
                                        p,
                                        cx.listener(|this, _, _, cx| {
                                            this.state.clear_checked();
                                            cx.notify();
                                        }),
                                    )),
                            )
                            .into_any_element()
                    } else {
                        div()
                            .flex()
                            .items_center()
                            .p(px(3.0))
                            .rounded(px(10.0))
                            .bg(p.surface_2)
                            .gap(px(2.0))
                            .children(
                                [AssignFilter::All, AssignFilter::Mine, AssignFilter::Unassigned]
                                    .into_iter()
                                    .map(|filter| {
                                        let active = self.state.assign_filter == filter;
                                        div()
                                            .id(SharedString::from(format!(
                                                "filter-{}",
                                                filter.label()
                                            )))
                                            .flex_1()
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .h(px(26.0))
                                            .rounded(px(7.5))
                                            .text_size(px(11.5))
                                            .font_weight(if active {
                                                FontWeight::SEMIBOLD
                                            } else {
                                                FontWeight::MEDIUM
                                            })
                                            .cursor_pointer()
                                            .bg(if active { p.surface } else { p.surface_2 })
                                            .text_color(if active { p.text } else { p.text_2 })
                                            .child(filter.label())
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.state.set_assign_filter(filter);
                                                this.emit_presence();
                                                cx.notify();
                                            }))
                                    }),
                            )
                            .into_any_element()
                    }),
            )
            // Scrollable List Content (Drafts / Outbox / Conversations)
            .child(if self.state.folder == FolderTab::Drafts {
                self.render_drafts_list(p, now, cx).into_any_element()
            } else if self.state.folder == FolderTab::Outbox {
                self.render_outbox_list(p, now, cx).into_any_element()
            } else if self.state.conversations.is_empty() {
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .items_center()
                    .justify_center()
                    .gap(px(8.0))
                    .p(px(24.0))
                    .child(icon(self.state.folder.icon(), 26.0, p.text_3))
                    .child(
                        div()
                            .text_size(px(13.5))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(p.text_2)
                            .child(if has_query {
                                "No matching conversations"
                            } else {
                                "Nothing here yet"
                            }),
                    )
                    .child(
                        div()
                            .text_size(px(12.0))
                            .text_color(p.text_3)
                            .child(if has_query {
                                "Try clearing your search or filters"
                            } else {
                                "You're all caught up"
                            }),
                    )
                    .into_any_element()
            } else {
                div()
                    .id("conversation-list")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .flex()
                    .flex_col()
                    .p(px(8.0))
                    .gap(px(3.0))
                    .children(self.state.conversations.iter().enumerate().map(|(i, conv)| {
                        self.render_conversation_row(i, conv, now, multi_address, p, cx)
                    }))
                    .into_any_element()
            })
    }

    fn render_drafts_list(
        &self,
        p: Palette,
        now: i64,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        if self.state.drafts.is_empty() {
            return div()
                .flex_1()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(8.0))
                .child(icon("icons/file-pen.svg", 24.0, p.text_3))
                .child(
                    div()
                        .text_size(px(13.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(p.text_2)
                        .child("No saved drafts"),
                )
                .into_any_element();
        }
        div()
            .id("drafts-list")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .p(px(8.0))
            .gap(px(4.0))
            .children(self.state.drafts.iter().map(|d| {
                let open_id = d.id.clone();
                let del_id = d.id.clone();
                div()
                    .id(SharedString::from(format!("draft-{}", d.id)))
                    .px(px(12.0))
                    .py(px(10.0))
                    .rounded(px(12.0))
                    .bg(p.surface)
                    .hover(move |s| s.bg(p.hover))
                    .border_1()
                    .border_color(p.border)
                    .cursor_pointer()
                    .flex()
                    .flex_col()
                    .gap(px(4.0))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.state.open_saved_draft(&open_id);
                        this.active_input = TextTarget::ComposeBody;
                        cx.notify();
                    }))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(6.0))
                                    .child(
                                        div()
                                            .text_size(px(12.5))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(p.danger)
                                            .child("Draft"),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(12.0))
                                            .text_color(p.text_2)
                                            .truncate()
                                            .child(if d.to.is_empty() {
                                                "(no recipient)".to_string()
                                            } else {
                                                format!("to {}", sanitize_display_text(&d.to))
                                            }),
                                    ),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(6.0))
                                    .child(
                                        div()
                                            .text_size(px(11.0))
                                            .text_color(p.text_3)
                                            .child(format_short_time(d.updated_at, now)),
                                    )
                                    .child(
                                        div()
                                            .id(SharedString::from(format!("del-draft-{}", d.id)))
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .size(px(22.0))
                                            .rounded(px(6.0))
                                            .hover(move |s| s.bg(p.surface_2))
                                            .child(icon("icons/trash.svg", 12.0, p.text_3))
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.state.delete_saved_draft(&del_id);
                                                cx.notify();
                                            })),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .text_size(px(13.0))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(p.text)
                            .truncate()
                            .child(if d.subject.is_empty() {
                                "(no subject)".to_string()
                            } else {
                                sanitize_display_text(&d.subject)
                            }),
                    )
                    .child(
                        div()
                            .text_size(px(12.0))
                            .text_color(p.text_3)
                            .truncate()
                            .child(sanitize_display_text(&d.snippet)),
                    )
            }))
            .into_any_element()
    }

    fn render_outbox_list(
        &self,
        p: Palette,
        now: i64,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        if self.state.outbox_items.is_empty() {
            return div()
                .flex_1()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(8.0))
                .child(icon("icons/send.svg", 24.0, p.text_3))
                .child(
                    div()
                        .text_size(px(13.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(p.text_2)
                        .child("Outbox is empty"),
                )
                .child(
                    div()
                        .text_size(px(12.0))
                        .text_color(p.text_3)
                        .child("Queued offline sends & actions appear here"),
                )
                .into_any_element();
        }
        div()
            .id("outbox-list")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .p(px(8.0))
            .gap(px(5.0))
            .children(self.state.outbox_items.iter().map(|item| {
                let cancel_id = item.id.clone();
                let (title, detail) = match item.kind {
                    OutboxKind::ComposeAndSend => {
                        let parsed =
                            serde_json::from_str::<serde_json::Value>(&item.payload_json).ok();
                        let to = parsed
                            .as_ref()
                            .and_then(|v| v.get("to"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("recipient");
                        let subj = parsed
                            .as_ref()
                            .and_then(|v| v.get("subject"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("(no subject)");
                        (format!("Send to {to}"), subj.to_string())
                    }
                    _ => ("Queued action".into(), item.payload_json.chars().take(80).collect()),
                };
                div()
                    .px(px(12.0))
                    .py(px(10.0))
                    .rounded(px(12.0))
                    .bg(p.surface)
                    .border_1()
                    .border_color(p.border)
                    .flex()
                    .flex_col()
                    .gap(px(4.0))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .text_size(px(13.0))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(p.text)
                                    .truncate()
                                    .child(sanitize_display_text(&title)),
                            )
                            .child(
                                div()
                                    .id(SharedString::from(format!("cancel-outbox-{}", item.id)))
                                    .px(px(8.0))
                                    .py(px(2.5))
                                    .rounded(px(7.0))
                                    .bg(p.surface_2)
                                    .hover(move |s| s.bg(p.hover))
                                    .text_size(px(11.0))
                                    .text_color(p.danger)
                                    .cursor_pointer()
                                    .child("Cancel")
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.state.cancel_outbox_item(&cancel_id);
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(
                        div()
                            .text_size(px(12.0))
                            .text_color(p.text_2)
                            .truncate()
                            .child(sanitize_display_text(&detail)),
                    )
                    .child(
                        div()
                            .text_size(px(11.0))
                            .text_color(p.text_3)
                            .child(format!(
                                "Queued {} · {} attempts{}",
                                format_short_time(item.created_at, now),
                                item.attempts,
                                item.last_error
                                    .as_deref()
                                    .map(|e| format!(" · {e}"))
                                    .unwrap_or_default()
                            )),
                    )
            }))
            .into_any_element()
    }

    fn render_conversation_row(
        &self,
        index: usize,
        conv: &ConversationSummary,
        now: i64,
        multi_address: bool,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let selected = index == self.state.selected_index;
        let checked = self.state.checked_threads.contains(&conv.thread_id);
        let check_tid = conv.thread_id.clone();
        let star_tid = conv.thread_id.clone();
        let ctx_tid = conv.thread_id.clone();
        let ctx_sender = conv.sender.clone();
        let ctx_unread = conv.unread;
        let ctx_muted = conv.muted;
        let ctx_assigned_me = conv
            .assignee
            .as_deref()
            .map(|a| a.eq_ignore_ascii_case(&self.state.actor_email))
            .unwrap_or(false);
        let is_starred = conv.starred;
        let sender_raw = conv
            .sender_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&conv.sender);
        let sender = sanitize_display_text(sender_raw);
        let subject = sanitize_display_text(&conv.subject);
        let snippet = parse_email_body(&conv.snippet)
            .text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let time_label = format_short_time(conv.created_at, now);
        let has_meta = multi_address || conv.assignee.is_some() || !conv.labels.is_empty();

        div()
            .id(SharedString::from(format!("row-{}", conv.thread_id)))
            .flex()
            .items_start()
            .gap(px(9.0))
            .px(px(10.0))
            .py(px(10.0))
            .rounded(px(12.0))
            .cursor_pointer()
            .bg(if selected || checked {
                p.soft
            } else {
                p.surface
            })
            .hover(move |s| {
                if selected || checked {
                    s.bg(p.soft)
                } else {
                    s.bg(p.hover)
                }
            })
            .on_click(cx.listener(move |this, _, _, cx| {
                this.active_input = TextTarget::None;
                this.context_menu = None;
                this.open_select = None;
                this.selection = None;
                let marked = this.state.open_conversation_and_read(index);
                this.run_and_sync(marked, cx);
            }))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, event: &MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_select = None;
                    this.state.select_index(index);
                    this.context_menu = Some(ContextMenuState {
                        position: event.position,
                        target: ContextTarget::Conversation {
                            index,
                            thread_id: ctx_tid.clone(),
                            sender: ctx_sender.clone(),
                            unread: ctx_unread,
                            starred: is_starred,
                            muted: ctx_muted,
                            assigned_to_me: ctx_assigned_me,
                        },
                    });
                    cx.notify();
                }),
            )
            // Checkbox + Avatar column
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(7.0))
                    .pt(px(2.0))
                    .child(
                        div()
                            .id(SharedString::from(format!("chk-{}", conv.thread_id)))
                            .flex()
                            .items_center()
                            .justify_center()
                            .size(px(16.0))
                            .rounded(px(5.0))
                            .border_1()
                            .border_color(if checked { p.accent } else { p.border_strong })
                            .bg(if checked { p.accent } else { p.surface })
                            .cursor_pointer()
                            .when(checked, |el| {
                                el.child(icon("icons/check.svg", 10.5, p.on_accent))
                            })
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.state.toggle_checked(&check_tid);
                                cx.notify();
                            })),
                    )
                    .child(avatar_circle(&sender, 34.0, p.dark)),
            )
            // Content column
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(2.5))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap(px(6.0))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(5.0))
                                    .min_w_0()
                                    .child(
                                        div()
                                            .text_size(px(13.5))
                                            .font_weight(if conv.unread {
                                                FontWeight::BOLD
                                            } else {
                                                FontWeight::MEDIUM
                                            })
                                            .text_color(p.text)
                                            .truncate()
                                            .child(sender),
                                    )
                                    .when(conv.message_count > 1, |el| {
                                        el.child(
                                            div()
                                                .px(px(5.5))
                                                .py(px(0.5))
                                                .rounded_full()
                                                .bg(if selected {
                                                    p.soft_strong
                                                } else {
                                                    p.surface_2
                                                })
                                                .text_size(px(10.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(p.text_2)
                                                .flex_shrink_0()
                                                .child(conv.message_count.to_string()),
                                        )
                                    }),
                            )
                            .child(
                                div()
                                    .text_size(px(11.5))
                                    .font_weight(if conv.unread {
                                        FontWeight::SEMIBOLD
                                    } else {
                                        FontWeight::NORMAL
                                    })
                                    .text_color(if conv.unread {
                                        p.accent_text
                                    } else {
                                        p.text_3
                                    })
                                    .flex_shrink_0()
                                    .child(time_label),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap(px(6.0))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_size(px(13.0))
                                    .font_weight(if conv.unread {
                                        FontWeight::SEMIBOLD
                                    } else {
                                        FontWeight::NORMAL
                                    })
                                    .text_color(if conv.unread { p.text } else { p.text_2 })
                                    .truncate()
                                    .child(subject),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(5.0))
                                    .flex_shrink_0()
                                    .when(conv.attachment_count > 0, |el| {
                                        el.child(icon("icons/paperclip.svg", 12.0, p.text_3))
                                    })
                                    .child(
                                        div()
                                            .id(SharedString::from(format!(
                                                "row-star-{}",
                                                conv.thread_id
                                            )))
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .size(px(18.0))
                                            .rounded(px(5.0))
                                            .cursor_pointer()
                                            .child(icon(
                                                if is_starred {
                                                    "icons/star-filled.svg"
                                                } else {
                                                    "icons/star.svg"
                                                },
                                                12.5,
                                                if is_starred { p.star } else { p.border_strong },
                                            ))
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                cx.stop_propagation();
                                                let ran = this
                                                    .state
                                                    .toggle_star_thread(&star_tid, is_starred);
                                                this.run_and_sync(ran, cx);
                                            })),
                                    )
                                    .when(conv.unread, |el| {
                                        el.child(div().size(px(8.0)).rounded_full().bg(p.accent))
                                    }),
                            ),
                    )
                    .child(
                        div()
                            .text_size(px(12.0))
                            .text_color(p.text_3)
                            .truncate()
                            .child(snippet),
                    )
                    .when(has_meta, |el| {
                        el.child(
                            div()
                                .flex()
                                .flex_wrap()
                                .items_center()
                                .gap(px(4.0))
                                .pt(px(3.0))
                                .when(multi_address, |row| {
                                    row.child(
                                        div()
                                            .px(px(6.0))
                                            .py(px(1.5))
                                            .rounded(px(6.0))
                                            .bg(if selected { p.surface } else { p.surface_2 })
                                            .text_size(px(10.5))
                                            .text_color(p.text_3)
                                            .child(sanitize_display_text(&conv.address)),
                                    )
                                })
                                .children(conv.assignee.as_ref().map(|a| {
                                    let short = a.split('@').next().unwrap_or(a);
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap(px(3.0))
                                        .px(px(6.0))
                                        .py(px(1.5))
                                        .rounded(px(6.0))
                                        .bg(if selected { p.surface } else { p.soft })
                                        .text_size(px(10.5))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(p.accent_text)
                                        .child(icon("icons/user-check.svg", 10.5, p.accent_text))
                                        .child(format!("@{}", sanitize_display_text(short)))
                                }))
                                .children(conv.labels.iter().take(2).map(|lbl| {
                                    div()
                                        .px(px(6.0))
                                        .py(px(1.5))
                                        .rounded(px(6.0))
                                        .bg(if selected { p.surface } else { p.surface_2 })
                                        .text_size(px(10.5))
                                        .text_color(p.text_2)
                                        .child(sanitize_display_text(lbl))
                                })),
                        )
                    }),
            )
    }

    fn render_reader_pane(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let now = now_ms();
        let presence = self.state.active_presence();
        let replying = presence
            .iter()
            .any(|actor| actor.state == PresenceState::Replying);
        let presence_text = if presence.is_empty() {
            None
        } else {
            let first = presence[0]
                .name
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&presence[0].email);
            let suffix = if replying {
                "is replying…"
            } else {
                "is viewing"
            };
            Some(format!("{} {suffix}", sanitize_display_text(first)))
        };

        let conv = self.state.selected_conversation().cloned();
        let total = self.state.conversations.len();
        let pos_label = if total > 0 {
            format!("{} of {total}", self.state.selected_index + 1)
        } else {
            "0 of 0".into()
        };
        let is_starred = conv.as_ref().map(|c| c.starred).unwrap_or(false);
        let is_unread = conv.as_ref().map(|c| c.unread).unwrap_or(false);
        let is_muted = conv.as_ref().map(|c| c.muted).unwrap_or(false);
        let is_trash = self.state.folder == FolderTab::Trash;
        let is_quarantine = self.state.folder == FolderTab::Quarantine;
        let is_snoozed = self.state.folder == FolderTab::Snoozed;
        let assignee_label = conv
            .as_ref()
            .and_then(|c| c.assignee.as_deref())
            .map(|a| format!("@{}", a.split('@').next().unwrap_or(a)))
            .unwrap_or_else(|| "Unassigned".into());
        let sender_to_block = conv.as_ref().map(|c| c.sender.clone()).unwrap_or_default();

        div()
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .flex_col()
            .bg(p.bg)
            // Seamless Folder-Aware Reader Toolbar
            .child(
                div()
                    .window_control_area(WindowControlArea::Drag)
                    .flex()
                    .items_center()
                    .justify_between()
                    .h(px(48.0))
                    .px(px(18.0))
                    .border_b_1()
                    .border_color(p.border)
                    .bg(p.surface)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(3.0))
                            .when(is_trash, |bar| {
                                bar.child(icon_toolbar_btn(
                                    "act-restore",
                                    "icons/rotate-ccw.svg",
                                    Some("Restore"),
                                    false,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        let ran = this.state.run_selected_action("restore", None);
                                        this.run_and_sync(ran, cx);
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-delete-forever",
                                    "icons/trash.svg",
                                    Some("Delete forever"),
                                    self.confirm_delete_forever,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        this.confirm_delete_forever = !this.confirm_delete_forever;
                                        cx.notify();
                                    }),
                                ))
                            })
                            .when(is_quarantine, |bar| {
                                bar.child(icon_toolbar_btn(
                                    "act-not-spam",
                                    "icons/rotate-ccw.svg",
                                    Some("Not spam"),
                                    false,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        let ran = this.state.run_selected_action("notSpam", None);
                                        this.run_and_sync(ran, cx);
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-delete-forever-q",
                                    "icons/trash.svg",
                                    Some("Delete forever"),
                                    self.confirm_delete_forever,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        this.confirm_delete_forever = !this.confirm_delete_forever;
                                        cx.notify();
                                    }),
                                ))
                            })
                            .when(!is_trash && !is_quarantine, |bar| {
                                bar.when(is_snoozed, |b| {
                                    b.child(icon_toolbar_btn(
                                        "act-unsnooze",
                                        "icons/inbox.svg",
                                        Some("Unsnooze"),
                                        false,
                                        p,
                                        cx.listener(|this, _, _, cx| {
                                            let ran =
                                                this.state.run_selected_action("unsnooze", None);
                                            this.run_and_sync(ran, cx);
                                        }),
                                    ))
                                })
                                .when(!is_snoozed, |b| {
                                    b.child(icon_toolbar_btn(
                                        "act-archive",
                                        "icons/archive.svg",
                                        Some(if self.state.folder == FolderTab::Archive {
                                            "Move to Inbox"
                                        } else {
                                            "Archive"
                                        }),
                                        false,
                                        p,
                                        cx.listener(|this, _, _, cx| {
                                            let act = if this.state.folder == FolderTab::Archive {
                                                "inbox"
                                            } else {
                                                "archive"
                                            };
                                            let ran = this.state.run_selected_action(act, None);
                                            this.run_and_sync(ran, cx);
                                        }),
                                    ))
                                })
                                .child(icon_toolbar_btn(
                                    "act-trash",
                                    "icons/trash.svg",
                                    None,
                                    false,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        let ran = this.state.run_selected_action("trash", None);
                                        this.run_and_sync(ran, cx);
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-spam",
                                    "icons/shield-alert.svg",
                                    None,
                                    false,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        let ran = this.state.run_selected_action("spam", None);
                                        this.run_and_sync(ran, cx);
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-unread",
                                    if is_unread {
                                        "icons/mail-open.svg"
                                    } else {
                                        "icons/mail.svg"
                                    },
                                    None,
                                    is_unread,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        let ran = this.state.toggle_unread();
                                        this.run_and_sync(ran, cx);
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-star",
                                    if is_starred {
                                        "icons/star-filled.svg"
                                    } else {
                                        "icons/star.svg"
                                    },
                                    None,
                                    is_starred,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        let ran = this.state.toggle_star();
                                        this.run_and_sync(ran, cx);
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-snooze",
                                    "icons/clock.svg",
                                    None,
                                    self.show_snooze,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        this.show_snooze = !this.show_snooze;
                                        this.show_labels = false;
                                        cx.notify();
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-labels",
                                    "icons/tag.svg",
                                    None,
                                    self.show_labels,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        this.show_labels = !this.show_labels;
                                        this.show_snooze = false;
                                        this.active_input = if this.show_labels {
                                            TextTarget::NewLabel
                                        } else {
                                            TextTarget::None
                                        };
                                        cx.notify();
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-mute",
                                    "icons/bell-off.svg",
                                    None,
                                    is_muted,
                                    p,
                                    cx.listener(|this, _, _, cx| {
                                        let ran = this.state.toggle_mute();
                                        this.run_and_sync(ran, cx);
                                    }),
                                ))
                                .child(icon_toolbar_btn(
                                    "act-block",
                                    "icons/ban.svg",
                                    None,
                                    false,
                                    p,
                                    cx.listener(move |this, _, _, cx| {
                                        if !sender_to_block.is_empty() {
                                            let ran =
                                                this.state.block_sender_pattern(&sender_to_block);
                                            this.run_and_sync(ran, cx);
                                        }
                                    }),
                                ))
                                .child(div().w(px(1.0)).h(px(18.0)).mx(px(3.0)).bg(p.border))
                                .child(select_trigger(
                                    "assignee-select-trigger",
                                    &assignee_label,
                                    self.is_select_open(OpenSelect::Assignee),
                                    p,
                                    cx.listener(|this, ev, _, cx| {
                                        this.toggle_select(OpenSelect::Assignee, ev, cx);
                                    }),
                                ))
                            }),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .child(
                                div()
                                    .text_size(px(11.5))
                                    .text_color(p.text_3)
                                    .child(pos_label),
                            )
                            .child(icon_toolbar_btn(
                                "nav-prev",
                                "icons/chevron-left.svg",
                                None,
                                false,
                                p,
                                cx.listener(|this, _, _, cx| {
                                    this.state.select_prev();
                                    this.emit_presence();
                                    cx.notify();
                                }),
                            ))
                            .child(icon_toolbar_btn(
                                "nav-next",
                                "icons/chevron-right.svg",
                                None,
                                false,
                                p,
                                cx.listener(|this, _, _, cx| {
                                    this.state.select_next();
                                    this.emit_presence();
                                    cx.notify();
                                }),
                            )),
                    ),
            )
            // Delete Forever confirmation banner
            .when(self.confirm_delete_forever, |el| {
                el.child(
                    div()
                        .mx(px(24.0))
                        .mt(px(12.0))
                        .px(px(14.0))
                        .py(px(10.0))
                        .rounded(px(12.0))
                        .bg(p.surface)
                        .border_1()
                        .border_color(p.danger)
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .text_size(px(12.5))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(p.danger)
                                .child("Permanently delete this conversation? This cannot be undone."),
                        )
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(8.0))
                                .child(
                                    div()
                                        .id("confirm-delete-yes")
                                        .px(px(10.0))
                                        .py(px(5.0))
                                        .rounded(px(8.0))
                                        .bg(p.danger)
                                        .text_size(px(12.0))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(p.on_accent)
                                        .cursor_pointer()
                                        .child("Delete forever")
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            let ran =
                                                this.state.run_selected_action("delete", None);
                                            this.run_and_sync(ran, cx);
                                        })),
                                )
                                .child(
                                    div()
                                        .id("confirm-delete-no")
                                        .px(px(10.0))
                                        .py(px(5.0))
                                        .rounded(px(8.0))
                                        .bg(p.surface_2)
                                        .text_size(px(12.0))
                                        .text_color(p.text_2)
                                        .cursor_pointer()
                                        .child("Cancel")
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.confirm_delete_forever = false;
                                            cx.notify();
                                        })),
                                ),
                        ),
                )
            })
            // Snooze Picker Bar
            .when(self.show_snooze, |el| {
                let presets: [(&str, i64); 3] = [
                    ("Later today (+4h)", now + 4 * 3_600_000),
                    ("Tomorrow (+24h)", now + 24 * 3_600_000),
                    ("Next week (+7d)", now + 7 * 24 * 3_600_000),
                ];
                el.child(
                    div()
                        .mx(px(24.0))
                        .mt(px(12.0))
                        .px(px(14.0))
                        .py(px(10.0))
                        .rounded(px(12.0))
                        .bg(p.surface)
                        .border_1()
                        .border_color(p.border)
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(8.0))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(8.0))
                                .child(icon("icons/clock.svg", 14.0, p.accent_text))
                                .child(
                                    div()
                                        .text_size(px(12.5))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(p.text)
                                        .child("Snooze until"),
                                )
                                .children(presets.into_iter().map(|(label, ts)| {
                                    div()
                                        .id(SharedString::from(format!("snooze-{label}")))
                                        .px(px(10.0))
                                        .py(px(5.0))
                                        .rounded(px(8.0))
                                        .bg(p.soft)
                                        .hover(move |s| s.bg(p.soft_strong))
                                        .text_size(px(12.0))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(p.accent_text)
                                        .cursor_pointer()
                                        .child(label)
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.show_snooze = false;
                                            let ran = this.state.snooze_selected(ts, label);
                                            this.run_and_sync(ran, cx);
                                        }))
                                })),
                        )
                        .child(
                            div()
                                .id("snooze-close")
                                .cursor_pointer()
                                .child(icon("icons/x.svg", 13.0, p.text_3))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.show_snooze = false;
                                    cx.notify();
                                })),
                        ),
                )
            })
            // Inline Label Editor Bar
            .when(self.show_labels, |el| {
                let current_labels = conv
                    .as_ref()
                    .map(|c| c.labels.clone())
                    .unwrap_or_default();
                let label_focused = self.active_input == TextTarget::NewLabel;
                el.child(
                    div()
                        .mx(px(24.0))
                        .mt(px(12.0))
                        .px(px(14.0))
                        .py(px(10.0))
                        .rounded(px(12.0))
                        .bg(p.surface)
                        .border_1()
                        .border_color(p.border)
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(px(8.0))
                        .child(icon("icons/tag.svg", 14.0, p.accent_text))
                        .children(current_labels.into_iter().map(|lbl| {
                            let lbl_rm = lbl.clone();
                            div()
                                .id(SharedString::from(format!("rm-lbl-{lbl}")))
                                .flex()
                                .items_center()
                                .gap(px(4.0))
                                .px(px(8.0))
                                .py(px(3.5))
                                .rounded_full()
                                .bg(p.soft)
                                .text_size(px(12.0))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(p.accent_text)
                                .cursor_pointer()
                                .child(sanitize_display_text(&lbl))
                                .child(icon("icons/x.svg", 11.0, p.accent_text))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    let ran = this.state.remove_label_selected(&lbl_rm);
                                    this.run_and_sync(ran, cx);
                                }))
                        }))
                        .child(
                            div()
                                .id("new-label-input")
                                .w(px(180.0))
                                .h(px(28.0))
                                .px(px(10.0))
                                .flex()
                                .items_center()
                                .rounded(px(8.0))
                                .border_1()
                                .border_color(if label_focused { p.accent } else { p.border })
                                .bg(p.surface_2)
                                .text_size(px(12.0))
                                .cursor_text()
                                .child(self.render_editable_field(
                                    "new-label-text",
                                    TextTarget::NewLabel,
                                    &self.new_label,
                                    "Add label + Enter",
                                    p,
                                    cx,
                                ))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.focus_input(TextTarget::NewLabel);
                                    cx.notify();
                                })),
                        ),
                )
            })
            // Main Reader Canvas
            .child(if let Some(conv) = conv {
                let all_expanded = self.state.all_messages_expanded();
                let multi_msg = self.state.selected_thread.len() > 1;
                div()
                    .id("thread-scroll")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .px(px(28.0))
                    .py(px(22.0))
                    .flex()
                    .flex_col()
                    .gap(px(14.0))
                    .child(
                        div()
                            .flex()
                            .items_start()
                            .justify_between()
                            .gap(px(12.0))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap(px(8.0))
                                    .child(
                                        div()
                                            .text_size(px(21.0))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(p.text)
                                            .child(sanitize_display_text(&conv.subject)),
                                    )
                                    .child(
                                        div()
                                            .flex()
                                            .flex_wrap()
                                            .items_center()
                                            .gap(px(6.0))
                                            .when(conv.muted, |row| {
                                                row.child(
                                                    div()
                                                        .flex()
                                                        .items_center()
                                                        .gap(px(4.0))
                                                        .px(px(8.0))
                                                        .py(px(2.5))
                                                        .rounded_full()
                                                        .bg(p.surface_2)
                                                        .text_size(px(11.5))
                                                        .text_color(p.text_2)
                                                        .child(icon(
                                                            "icons/bell-off.svg",
                                                            11.0,
                                                            p.text_3,
                                                        ))
                                                        .child("Muted"),
                                                )
                                            })
                                            .children(conv.labels.iter().map(|lbl| {
                                                div()
                                                    .px(px(8.0))
                                                    .py(px(2.5))
                                                    .rounded_full()
                                                    .bg(p.soft)
                                                    .text_size(px(11.5))
                                                    .font_weight(FontWeight::MEDIUM)
                                                    .text_color(p.accent_text)
                                                    .child(sanitize_display_text(lbl))
                                            }))
                                            .when_some(presence_text, |row, text| {
                                                row.child(
                                                    div()
                                                        .flex()
                                                        .items_center()
                                                        .gap(px(5.0))
                                                        .px(px(9.0))
                                                        .py(px(2.5))
                                                        .rounded_full()
                                                        .bg(if replying {
                                                            p.warn_bg
                                                        } else {
                                                            p.soft
                                                        })
                                                        .text_size(px(11.5))
                                                        .font_weight(FontWeight::MEDIUM)
                                                        .text_color(if replying {
                                                            p.warn_text
                                                        } else {
                                                            p.accent_text
                                                        })
                                                        .child(icon(
                                                            if replying {
                                                                "icons/pencil.svg"
                                                            } else {
                                                                "icons/eye.svg"
                                                            },
                                                            11.5,
                                                            if replying {
                                                                p.warn_text
                                                            } else {
                                                                p.accent_text
                                                            },
                                                        ))
                                                        .child(text),
                                                )
                                            }),
                                    ),
                            )
                            .when(multi_msg, |el| {
                                el.child(
                                    div()
                                        .id("toggle-expand-all")
                                        .flex()
                                        .items_center()
                                        .gap(px(5.0))
                                        .px(px(10.0))
                                        .py(px(6.0))
                                        .rounded(px(9.0))
                                        .border_1()
                                        .border_color(p.border)
                                        .bg(p.surface)
                                        .hover(move |s| s.bg(p.hover))
                                        .text_size(px(12.0))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(p.text_2)
                                        .cursor_pointer()
                                        .flex_shrink_0()
                                        .child(icon("icons/chevrons-up-down.svg", 13.0, p.text_2))
                                        .child(if all_expanded {
                                            "Collapse all"
                                        } else {
                                            "Expand all"
                                        })
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.state.toggle_expand_all();
                                            cx.notify();
                                        })),
                                )
                            }),
                    )
                    .children(
                        self.state
                            .selected_thread
                            .iter()
                            .map(|m| self.render_message_card(m, now, p, cx)),
                    )
                    .child(if let Some(draft) = &self.state.compose {
                        self.render_composer_card(draft, p, cx).into_any_element()
                    } else {
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .pt(px(4.0))
                            .pb(px(20.0))
                            .child(
                                div()
                                    .id("reply-primary-btn")
                                    .flex()
                                    .items_center()
                                    .gap(px(7.0))
                                    .h(px(36.0))
                                    .px(px(16.0))
                                    .rounded(px(11.0))
                                    .bg(p.accent)
                                    .hover(move |s| s.bg(p.accent_hover))
                                    .text_color(p.on_accent)
                                    .text_size(px(13.0))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .cursor_pointer()
                                    .child(icon("icons/reply.svg", 14.0, p.on_accent))
                                    .child("Reply")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.state.open_reply_mode("reply");
                                        this.active_input = TextTarget::ComposeBody;
                                        this.emit_presence();
                                        cx.notify();
                                    })),
                            )
                            .child(secondary_action_btn(
                                "reply-all-btn",
                                "icons/reply-all.svg",
                                "Reply all",
                                p,
                                cx.listener(|this, _, _, cx| {
                                    this.state.open_reply_mode("replyAll");
                                    this.active_input = TextTarget::ComposeBody;
                                    this.emit_presence();
                                    cx.notify();
                                }),
                            ))
                            .child(secondary_action_btn(
                                "forward-btn",
                                "icons/forward.svg",
                                "Forward",
                                p,
                                cx.listener(|this, _, _, cx| {
                                    this.state.open_reply_mode("forward");
                                    this.active_input = TextTarget::ComposeTo;
                                    this.emit_presence();
                                    cx.notify();
                                }),
                            ))
                            .into_any_element()
                    })
                    .into_any_element()
            } else if let Some(draft) = &self.state.compose {
                div()
                    .id("standalone-compose-scroll")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .p(px(28.0))
                    .child(self.render_composer_card(draft, p, cx))
                    .into_any_element()
            } else {
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .items_center()
                    .justify_center()
                    .gap(px(10.0))
                    .child(logo_mark(36.0, p.logo))
                    .child(
                        div()
                            .text_size(px(14.0))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(p.text_2)
                            .child("Select a conversation to read"),
                    )
                    .child(
                        div()
                            .text_size(px(12.0))
                            .text_color(p.text_3)
                            .child("Press c to compose · / to search · g i for Inbox · ? for shortcuts"),
                    )
                    .into_any_element()
            })
    }

    fn render_message_card(
        &self,
        m: &Message,
        now: i64,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let expanded = self.state.expanded_messages.contains(&m.id);
        let quote_open = self.state.expanded_quotes.contains(&m.id);
        let headers_open = self.state.expanded_headers.contains(&m.id);
        let msg_id = m.id.clone();
        let quote_id = m.id.clone();
        let hdr_id = m.id.clone();
        let ctx_msg_id = m.id.clone();
        let ctx_msg_sender = m.sender.clone();
        let ctx_msg_body = sanitize_display_text(&m.body);
        let body_block_id = format!("body-{}", m.id);
        let quote_block_id = format!("quote-{}", m.id);
        let sender_raw = m
            .sender_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&m.sender);
        let sender_name = sanitize_display_text(sender_raw);
        let sender_email = sanitize_display_text(&m.sender);
        let recipient = sanitize_display_text(&m.recipient);
        let clean_body = sanitize_display_text(&m.body);
        let (main_raw, quoted_raw) = split_quoted_body(&clean_body);
        let parsed_main = parse_email_body(&main_raw);
        let parsed_quoted = quoted_raw.as_deref().map(parse_email_body);
        let images_revealed = self.revealed_images.contains(&m.id);
        let img_msg_id = m.id.clone();
        let preview = parsed_main
            .text
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("")
            .to_string();

        if !expanded {
            return div()
                .id(SharedString::from(format!("msg-fold-{}", m.id)))
                .flex()
                .items_center()
                .gap(px(10.0))
                .px(px(16.0))
                .py(px(11.0))
                .rounded(px(14.0))
                .bg(p.surface)
                .border_1()
                .border_color(p.border)
                .hover(move |s| s.bg(p.hover))
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.state.toggle_message_expanded(&msg_id);
                    cx.notify();
                }))
                .child(avatar_circle(&sender_name, 30.0, p.dark))
                .child(
                    div()
                        .text_size(px(13.0))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(p.text)
                        .flex_shrink_0()
                        .child(sender_name),
                )
                .when_some(m.sent_by.as_ref(), |el, by| {
                    let short = by.split('@').next().unwrap_or(by);
                    el.child(
                        div()
                            .px(px(6.0))
                            .py(px(1.0))
                            .rounded(px(6.0))
                            .bg(p.soft)
                            .text_size(px(10.5))
                            .text_color(p.accent_text)
                            .flex_shrink_0()
                            .child(format!("via {}", sanitize_display_text(short))),
                    )
                })
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_size(px(12.5))
                        .text_color(p.text_3)
                        .truncate()
                        .child(preview),
                )
                .when(!m.attachments.is_empty(), |el| {
                    el.child(icon("icons/paperclip.svg", 13.0, p.text_3))
                })
                .child(
                    div()
                        .text_size(px(11.5))
                        .text_color(p.text_3)
                        .flex_shrink_0()
                        .child(format_short_time(m.created_at, now)),
                )
                .into_any_element();
        }

        div()
            .id(SharedString::from(format!("msg-card-{}", m.id)))
            .flex()
            .flex_col()
            .rounded(px(16.0))
            .bg(p.surface)
            .border_1()
            .border_color(p.border)
            .shadow_xs()
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, event: &MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.open_select = None;
                    this.context_menu = Some(ContextMenuState {
                        position: event.position,
                        target: ContextTarget::Message {
                            message_id: ctx_msg_id.clone(),
                            sender: ctx_msg_sender.clone(),
                            body: ctx_msg_body.clone(),
                        },
                    });
                    cx.notify();
                }),
            )
            .child(
                div()
                    .id(SharedString::from(format!("msg-head-{}", m.id)))
                    .flex()
                    .items_start()
                    .justify_between()
                    .gap(px(12.0))
                    .px(px(18.0))
                    .pt(px(16.0))
                    .pb(px(12.0))
                    .border_b_1()
                    .border_color(p.border)
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.state.toggle_message_expanded(&msg_id);
                        cx.notify();
                    }))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(11.0))
                            .min_w_0()
                            .child(avatar_circle(&sender_name, 38.0, p.dark))
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(2.0))
                                    .min_w_0()
                                    .child(
                                        div()
                                            .flex()
                                            .flex_wrap()
                                            .items_center()
                                            .gap(px(6.0))
                                            .child(
                                                div()
                                                    .text_size(px(14.0))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(p.text)
                                                    .child(sender_name),
                                            )
                                            .child(
                                                div()
                                                    .text_size(px(12.0))
                                                    .text_color(p.text_3)
                                                    .child(format!("<{sender_email}>")),
                                            )
                                            .when_some(m.sent_by.as_ref(), |el, by| {
                                                el.child(
                                                    div()
                                                        .px(px(7.0))
                                                        .py(px(1.5))
                                                        .rounded_full()
                                                        .bg(p.soft)
                                                        .text_size(px(11.0))
                                                        .font_weight(FontWeight::MEDIUM)
                                                        .text_color(p.accent_text)
                                                        .child(format!(
                                                            "Sent by {}",
                                                            sanitize_display_text(by)
                                                        )),
                                                )
                                            }),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(12.0))
                                            .text_color(p.text_3)
                                            .child(format!("to {recipient}")),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.0))
                            .flex_shrink_0()
                            .child(
                                div()
                                    .text_size(px(12.0))
                                    .text_color(p.text_3)
                                    .child(format_relative(m.created_at, now)),
                            )
                            .child(
                                div()
                                    .id(SharedString::from(format!("msg-hdrs-{}", m.id)))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .size(px(26.0))
                                    .rounded(px(7.0))
                                    .bg(if headers_open { p.soft } else { p.surface })
                                    .hover(move |s| s.bg(p.hover))
                                    .cursor_pointer()
                                    .child(icon(
                                        "icons/code.svg",
                                        13.5,
                                        if headers_open {
                                            p.accent_text
                                        } else {
                                            p.text_3
                                        },
                                    ))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.state.toggle_headers_expanded(&hdr_id);
                                        cx.notify();
                                    })),
                            )
                            .child(
                                div()
                                    .id(SharedString::from(format!("msg-reply-{}", m.id)))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .size(px(26.0))
                                    .rounded(px(7.0))
                                    .hover(move |s| s.bg(p.hover))
                                    .cursor_pointer()
                                    .child(icon("icons/reply.svg", 14.0, p.text_2))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.state.open_reply_mode("reply");
                                        this.active_input = TextTarget::ComposeBody;
                                        this.emit_presence();
                                        cx.notify();
                                    })),
                            ),
                    ),
            )
            // Optional technical headers / source panel (matching Web's Message Details / Source)
            .when(headers_open, |el| {
                el.child(
                    div()
                        .px(px(18.0))
                        .py(px(10.0))
                        .bg(p.side)
                        .border_b_1()
                        .border_color(p.border)
                        .flex()
                        .flex_col()
                        .gap(px(3.0))
                        .text_size(px(11.5))
                        .text_color(p.text_2)
                        .child(format!("From: {sender_email}"))
                        .child(format!("To: {recipient}"))
                        .child(format!("Mailbox: {}", sanitize_display_text(&m.address)))
                        .child(format!(
                            "Message-ID: {}",
                            m.internet_id.as_deref().unwrap_or(&m.id)
                        ))
                        .child(format!(
                            "Delivery: {} · Size: {} bytes",
                            m.delivery, m.raw_bytes
                        )),
                )
            })
            // Rich Selectable Body + Remote-Image Privacy Shield + Clickable Links + Folded Quoted History (`•••`) + Attachments
            .child(
                div()
                    .px(px(18.0))
                    .py(px(16.0))
                    .flex()
                    .flex_col()
                    .gap(px(10.0))
                    .when(!parsed_main.blocked_images.is_empty(), |el| {
                        let count = parsed_main.blocked_images.len();
                        let imgs = parsed_main.blocked_images.clone();
                        el.child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(6.0))
                                .px(px(12.0))
                                .py(px(8.0))
                                .rounded(px(10.0))
                                .bg(p.side)
                                .border_1()
                                .border_color(p.border)
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .gap(px(8.0))
                                        .child(
                                            div()
                                                .flex()
                                                .items_center()
                                                .gap(px(7.0))
                                                .child(icon("icons/image.svg", 13.5, p.accent_text))
                                                .child(
                                                    div()
                                                        .text_size(px(12.0))
                                                        .font_weight(FontWeight::MEDIUM)
                                                        .text_color(p.text_2)
                                                        .child(format!(
                                                            "{} remote {} blocked to protect your privacy",
                                                            count,
                                                            if count == 1 { "image" } else { "images" }
                                                        )),
                                                ),
                                        )
                                        .child(
                                            div()
                                                .id(SharedString::from(format!(
                                                    "toggle-imgs-{}",
                                                    img_msg_id
                                                )))
                                                .px(px(8.0))
                                                .py(px(3.0))
                                                .rounded(px(7.0))
                                                .bg(p.surface)
                                                .border_1()
                                                .border_color(p.border)
                                                .hover(move |s| s.bg(p.hover))
                                                .text_size(px(11.5))
                                                .font_weight(FontWeight::MEDIUM)
                                                .text_color(p.accent_text)
                                                .cursor_pointer()
                                                .child(if images_revealed {
                                                    "Hide URLs"
                                                } else {
                                                    "Inspect URLs"
                                                })
                                                .on_click(cx.listener(move |this, _, _, cx| {
                                                    if !this.revealed_images.remove(&img_msg_id) {
                                                        this.revealed_images
                                                            .insert(img_msg_id.clone());
                                                    }
                                                    cx.notify();
                                                })),
                                        ),
                                )
                                .when(images_revealed, |box_el| {
                                    box_el.children(imgs.into_iter().enumerate().map(|(ix, img)| {
                                        let open_u = img.url.clone();
                                        div()
                                            .id(SharedString::from(format!(
                                                "img-url-{}-{ix}",
                                                m.id
                                            )))
                                            .flex()
                                            .items_center()
                                            .justify_between()
                                            .gap(px(8.0))
                                            .px(px(8.0))
                                            .py(px(4.0))
                                            .rounded(px(7.0))
                                            .bg(p.surface)
                                            .hover(move |s| s.bg(p.hover))
                                            .cursor_pointer()
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.handle_link_click(&open_u, cx);
                                            }))
                                            .child(
                                                div()
                                                    .text_size(px(11.5))
                                                    .text_color(p.text_2)
                                                    .truncate()
                                                    .child(if img.alt.is_empty() {
                                                        img.url.clone()
                                                    } else {
                                                        format!("{} ({})", img.alt, img.domain)
                                                    }),
                                            )
                                            .child(icon(
                                                "icons/external-link.svg",
                                                12.0,
                                                p.accent_text,
                                            ))
                                    }))
                                }),
                        )
                    })
                    .child(self.render_rich_selectable_text(
                        body_block_id,
                        &parsed_main,
                        14.0,
                        22.0,
                        p.text,
                        p,
                        cx,
                    ))
                    .when(!parsed_main.links.is_empty(), |el| {
                        let links = parsed_main.links.clone();
                        el.child(
                            div()
                                .flex()
                                .flex_wrap()
                                .gap(px(6.0))
                                .pt(px(4.0))
                                .children(links.into_iter().enumerate().map(|(lix, link)| {
                                    let target_url = link.url.clone();
                                    let chip_icon = if link.is_mailto {
                                        "icons/mail.svg"
                                    } else {
                                        "icons/external-link.svg"
                                    };
                                    div()
                                        .id(SharedString::from(format!("link-{}-{lix}", m.id)))
                                        .flex()
                                        .items_center()
                                        .gap(px(5.0))
                                        .px(px(9.0))
                                        .py(px(4.0))
                                        .rounded(px(8.0))
                                        .bg(p.soft)
                                        .hover(move |s| s.bg(p.soft_strong))
                                        .border_1()
                                        .border_color(p.border)
                                        .text_size(px(11.5))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(p.accent_text)
                                        .cursor_pointer()
                                        .child(icon(chip_icon, 11.5, p.accent_text))
                                        .child(sanitize_display_text(&link.domain))
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.handle_link_click(&target_url, cx);
                                        }))
                                })),
                        )
                    })
                    .when_some(parsed_quoted, |el, quoted| {
                        el.child(
                            div()
                                .flex()
                                .flex_col()
                                .gap(px(8.0))
                                .child(
                                    div()
                                        .id(SharedString::from(format!("quote-toggle-{}", m.id)))
                                        .w(px(34.0))
                                        .h(px(20.0))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .rounded_full()
                                        .bg(p.surface_2)
                                        .hover(move |s| s.bg(p.hover))
                                        .border_1()
                                        .border_color(p.border)
                                        .cursor_pointer()
                                        .child(icon("icons/ellipsis.svg", 13.0, p.text_2))
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.state.toggle_quote_expanded(&quote_id);
                                            cx.notify();
                                        })),
                                )
                                .when(quote_open, |q_el| {
                                    q_el.child(
                                        div()
                                            .pl(px(12.0))
                                            .border_l_2()
                                            .border_color(p.border_strong)
                                            .child(self.render_rich_selectable_text(
                                                quote_block_id.clone(),
                                                &quoted,
                                                13.0,
                                                20.0,
                                                p.text_3,
                                                p,
                                                cx,
                                            )),
                                    )
                                }),
                        )
                    })
                    .when(!m.attachments.is_empty(), |el| {
                        el.child(
                            div()
                                .flex()
                                .flex_wrap()
                                .gap(px(8.0))
                                .pt(px(8.0))
                                .border_t_1()
                                .border_color(p.border)
                                .children(m.attachments.iter().enumerate().map(|(att_idx, att)| {
                                    let att_msg_id = m.id.clone();
                                    let att_name = att.clone();
                                    div()
                                        .id(SharedString::from(format!(
                                            "att-{}-{att_idx}",
                                            m.id
                                        )))
                                        .flex()
                                        .items_center()
                                        .gap(px(6.0))
                                        .px(px(10.0))
                                        .py(px(6.0))
                                        .rounded(px(10.0))
                                        .bg(p.surface_2)
                                        .hover(move |s| s.bg(p.hover))
                                        .border_1()
                                        .border_color(p.border)
                                        .text_size(px(12.0))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(p.text_2)
                                        .cursor_pointer()
                                        .child(icon("icons/paperclip.svg", 13.0, p.accent_text))
                                        .child(sanitize_display_text(att))
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            if this.state.connected_server.is_some() {
                                                this.backend.send(BackendCommand::OpenAttachment {
                                                    message_id: att_msg_id.clone(),
                                                    index: att_idx,
                                                    filename: att_name.clone(),
                                                });
                                            } else {
                                                match this.state.cache_preview_attachment(
                                                    &att_msg_id,
                                                    att_idx,
                                                    &att_name,
                                                ) {
                                                    Ok(path) => match open_local_path(&path) {
                                                        Ok(()) => {
                                                            this.state.status =
                                                                format!("Opened {att_name}");
                                                        }
                                                        Err(err) => {
                                                            this.state.status = err;
                                                        }
                                                    },
                                                    Err(err) => {
                                                        this.state.status = err;
                                                    }
                                                }
                                            }
                                            cx.notify();
                                        }))
                                })),
                        )
                    }),
            )
            .into_any_element()
    }

    fn render_composer_card(
        &self,
        draft: &ComposeState,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let to_focused = self.active_input == TextTarget::ComposeTo;
        let cc_focused = self.active_input == TextTarget::ComposeCc;
        let bcc_focused = self.active_input == TextTarget::ComposeBcc;
        let subj_focused = self.active_input == TextTarget::ComposeSubject;
        let body_focused = self.active_input == TextTarget::ComposeBody;

        div()
            .flex()
            .flex_col()
            .rounded(px(16.0))
            .bg(p.surface)
            .border_1()
            .border_color(p.accent)
            .shadow_sm()
            .overflow_hidden()
            // Top bar: From cycler + Cc/Bcc toggle + Close X
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .px(px(16.0))
                    .py(px(10.0))
                    .bg(p.side)
                    .border_b_1()
                    .border_color(p.border)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .child(
                                div()
                                    .text_size(px(12.0))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(p.text_3)
                                    .child("From"),
                            )
                            .child(select_trigger(
                                "compose-from-select",
                                &sanitize_display_text(&draft.from),
                                self.is_select_open(OpenSelect::ComposeFrom),
                                p,
                                cx.listener(|this, ev, _, cx| {
                                    this.toggle_select(OpenSelect::ComposeFrom, ev, cx);
                                }),
                            )),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.0))
                            .child(
                                div()
                                    .id("compose-toggle-cc")
                                    .px(px(8.0))
                                    .py(px(3.0))
                                    .rounded(px(7.0))
                                    .bg(if draft.show_cc_bcc { p.soft } else { p.surface })
                                    .border_1()
                                    .border_color(p.border)
                                    .text_size(px(11.5))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(if draft.show_cc_bcc {
                                        p.accent_text
                                    } else {
                                        p.text_2
                                    })
                                    .cursor_pointer()
                                    .child("Cc / Bcc")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        if let Some(c) = &mut this.state.compose {
                                            c.show_cc_bcc = !c.show_cc_bcc;
                                        }
                                        cx.notify();
                                    })),
                            )
                            .child(
                                div()
                                    .id("compose-close-x")
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .size(px(26.0))
                                    .rounded(px(7.0))
                                    .cursor_pointer()
                                    .hover(move |s| s.bg(p.hover))
                                    .child(icon("icons/x.svg", 14.0, p.text_2))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.state.compose = None;
                                        this.active_input = TextTarget::None;
                                        this.emit_presence();
                                        cx.notify();
                                    })),
                            ),
                    ),
            )
            // To field
            .child(self.render_compose_row(
                "compose-to",
                "To",
                TextTarget::ComposeTo,
                &draft.to,
                "recipient@example.com",
                to_focused,
                p,
                cx,
            ))
            // Optional Cc & Bcc rows
            .when(draft.show_cc_bcc, |el| {
                el.child(self.render_compose_row(
                    "compose-cc",
                    "Cc",
                    TextTarget::ComposeCc,
                    &draft.cc,
                    "cc@example.com",
                    cc_focused,
                    p,
                    cx,
                ))
                .child(self.render_compose_row(
                    "compose-bcc",
                    "Bcc",
                    TextTarget::ComposeBcc,
                    &draft.bcc,
                    "bcc@example.com",
                    bcc_focused,
                    p,
                    cx,
                ))
            })
            // Subject field
            .child(self.render_compose_row(
                "compose-subject",
                "Subject",
                TextTarget::ComposeSubject,
                &draft.subject,
                "Subject",
                subj_focused,
                p,
                cx,
            ))
            // Body field
            .child(
                div()
                    .id("compose-body")
                    .min_h(px(140.0))
                    .px(px(16.0))
                    .py(px(14.0))
                    .text_size(px(14.0))
                    .line_height(px(21.0))
                    .cursor_text()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.focus_input(TextTarget::ComposeBody);
                        cx.notify();
                    }))
                    .child(self.render_editable_field(
                        "compose-body-text",
                        TextTarget::ComposeBody,
                        &draft.body,
                        if body_focused {
                            "Write your message… (Enter for new line, ⌘↵ to send)"
                        } else {
                            "Write your message…"
                        },
                        p,
                        cx,
                    )),
            )
            // Send / Save Draft / Discard footer
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .px(px(16.0))
                    .py(px(10.0))
                    .border_t_1()
                    .border_color(p.border)
                    .bg(p.side)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .child(
                                div()
                                    .id("send-compose")
                                    .flex()
                                    .items_center()
                                    .gap(px(7.0))
                                    .h(px(34.0))
                                    .px(px(15.0))
                                    .rounded(px(10.0))
                                    .bg(p.accent)
                                    .hover(move |s| s.bg(p.accent_hover))
                                    .text_color(p.on_accent)
                                    .text_size(px(13.0))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .cursor_pointer()
                                    .child(icon("icons/send.svg", 13.5, p.on_accent))
                                    .child("Send")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.trigger_send_with_undo(cx);
                                    })),
                            )
                            .child(secondary_action_btn(
                                "save-draft-btn",
                                "icons/file-pen.svg",
                                "Save draft",
                                p,
                                cx.listener(|this, _, _, cx| {
                                    this.state.save_current_draft();
                                    cx.notify();
                                }),
                            ))
                            .child(
                                div()
                                    .text_size(px(11.5))
                                    .text_color(p.text_3)
                                    .child(if self.undo_send_secs > 0 {
                                        format!("⌘↵ send ({}s undo)", self.undo_send_secs)
                                    } else {
                                        "⌘↵ send".into()
                                    }),
                            ),
                    )
                    .child(secondary_action_btn(
                        "discard-compose",
                        "icons/trash.svg",
                        "Discard",
                        p,
                        cx.listener(|this, _, _, cx| {
                            this.state.compose = None;
                            this.active_input = TextTarget::None;
                            this.emit_presence();
                            cx.notify();
                        }),
                    )),
            )
    }

    fn render_settings_view(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let active = self.settings_section;
        let url_focused = self.active_input == TextTarget::ConnectUrl;
        let block_focused = self.active_input == TextTarget::NewBlockPattern;
        let connected_host = self
            .state
            .connected_server
            .as_deref()
            .and_then(|u| url::Url::parse(u).ok())
            .and_then(|u| u.host_str().map(ToString::to_string));

        div()
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .bg(p.bg)
            // Left Settings Section Nav (matching Web's settingsLayout)
            .child(
                div()
                    .w(px(290.0))
                    .flex_shrink_0()
                    .h_full()
                    .bg(p.surface)
                    .border_r_1()
                    .border_color(p.border)
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .window_control_area(WindowControlArea::Drag)
                            .h(px(48.0))
                            .px(px(16.0))
                            .flex()
                            .items_center()
                            .justify_between()
                            .border_b_1()
                            .border_color(p.border)
                            .child(
                                div()
                                    .text_size(px(18.0))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(p.text)
                                    .child("Settings"),
                            )
                            .child(
                                div()
                                    .id("settings-back-mail")
                                    .px(px(9.0))
                                    .py(px(4.0))
                                    .rounded(px(8.0))
                                    .bg(p.surface_2)
                                    .hover(move |s| s.bg(p.hover))
                                    .text_size(px(12.0))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(p.text_2)
                                    .cursor_pointer()
                                    .child("Back to mail")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.in_settings = false;
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(
                        div()
                            .p(px(10.0))
                            .flex()
                            .flex_col()
                            .gap(px(4.0))
                            .children(SettingsSection::ALL.into_iter().map(|sec| {
                                let is_active = sec == active;
                                div()
                                    .id(SharedString::from(format!("sec-{}", sec.label())))
                                    .flex()
                                    .items_center()
                                    .gap(px(10.0))
                                    .px(px(11.0))
                                    .py(px(10.0))
                                    .rounded(px(11.0))
                                    .cursor_pointer()
                                    .bg(if is_active { p.soft } else { p.surface })
                                    .hover(move |s| {
                                        if is_active {
                                            s.bg(p.soft)
                                        } else {
                                            s.bg(p.hover)
                                        }
                                    })
                                    .child(icon(
                                        sec.icon(),
                                        16.0,
                                        if is_active { p.accent_text } else { p.text_2 },
                                    ))
                                    .child(
                                        div()
                                            .flex()
                                            .flex_col()
                                            .gap(px(1.5))
                                            .child(
                                                div()
                                                    .text_size(px(13.5))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(if is_active {
                                                        p.accent_text
                                                    } else {
                                                        p.text
                                                    })
                                                    .child(sec.label()),
                                            )
                                            .child(
                                                div()
                                                    .text_size(px(11.5))
                                                    .text_color(p.text_3)
                                                    .child(sec.hint()),
                                            ),
                                    )
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.settings_section = sec;
                                        this.active_input = TextTarget::None;
                                        cx.notify();
                                    }))
                            })),
                    ),
            )
            // Right Settings Content Area
            .child(
                div()
                    .id("settings-content-scroll")
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .overflow_y_scroll()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .window_control_area(WindowControlArea::Drag)
                            .h(px(48.0))
                            .px(px(28.0))
                            .flex()
                            .items_center()
                            .border_b_1()
                            .border_color(p.border)
                            .bg(p.surface)
                            .child(
                                div()
                                    .text_size(px(16.0))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(p.text)
                                    .child(active.label()),
                            ),
                    )
                    .child(
                        div()
                            .p(px(28.0))
                            .flex()
                            .flex_col()
                            .gap(px(16.0))
                            .max_w(px(720.0))
                            .child(match active {
                                SettingsSection::General => div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(16.0))
                                    .child(
                                        settings_card(
                                            "Appearance",
                                            "Choose how Powerbox looks on this Mac. Saved automatically in local SQLite.",
                                            p,
                                        )
                                        .child(
                                            div()
                                                .flex()
                                                .items_center()
                                                .justify_between()
                                                .child(
                                                    div()
                                                        .text_size(px(13.0))
                                                        .font_weight(FontWeight::MEDIUM)
                                                        .text_color(p.text)
                                                        .child("Mode"),
                                                )
                                                .child(
                                                    div()
                                                        .flex()
                                                        .p(px(3.0))
                                                        .rounded(px(10.0))
                                                        .bg(p.surface_2)
                                                        .gap(px(3.0))
                                                        .child(mode_pill(
                                                            "mode-light",
                                                            "Light",
                                                            !self.dark_mode,
                                                            p,
                                                            cx.listener(|this, _, _, cx| {
                                                                this.dark_mode = false;
                                                                this.persist_ui_prefs();
                                                                cx.notify();
                                                            }),
                                                        ))
                                                        .child(mode_pill(
                                                            "mode-dark",
                                                            "Dark",
                                                            self.dark_mode,
                                                            p,
                                                            cx.listener(|this, _, _, cx| {
                                                                this.dark_mode = true;
                                                                this.persist_ui_prefs();
                                                                cx.notify();
                                                            }),
                                                        )),
                                                ),
                                        )
                                        .child(
                                            div()
                                                .flex()
                                                .flex_col()
                                                .gap(px(8.0))
                                                .child(
                                                    div()
                                                        .flex()
                                                        .items_center()
                                                        .justify_between()
                                                        .child(
                                                            div()
                                                                .text_size(px(13.0))
                                                                .font_weight(FontWeight::MEDIUM)
                                                                .text_color(p.text)
                                                                .child("Color theme"),
                                                        )
                                                        .child(select_trigger(
                                                            "settings-theme-select",
                                                            self.theme.label(),
                                                            self.is_select_open(
                                                                OpenSelect::SettingsTheme,
                                                            ),
                                                            p,
                                                            cx.listener(|this, ev, _, cx| {
                                                                this.toggle_select(
                                                                    OpenSelect::SettingsTheme,
                                                                    ev,
                                                                    cx,
                                                                );
                                                            }),
                                                        )),
                                                )
                                                .child(div().flex().flex_wrap().gap(px(8.0)).children(
                                                    ThemeId::ALL.into_iter().map(|t| {
                                                        let is_cur = self.theme == t;
                                                        div()
                                                            .id(SharedString::from(format!(
                                                                "settings-theme-{}",
                                                                t.key()
                                                            )))
                                                            .flex()
                                                            .items_center()
                                                            .gap(px(7.0))
                                                            .px(px(10.0))
                                                            .py(px(7.0))
                                                            .rounded(px(10.0))
                                                            .border_1()
                                                            .border_color(if is_cur {
                                                                p.accent
                                                            } else {
                                                                p.border
                                                            })
                                                            .bg(if is_cur {
                                                                p.soft
                                                            } else {
                                                                p.surface
                                                            })
                                                            .cursor_pointer()
                                                            .child(
                                                                div()
                                                                    .size(px(14.0))
                                                                    .rounded_full()
                                                                    .bg(t.swatch()),
                                                            )
                                                            .child(
                                                                div()
                                                                    .text_size(px(12.5))
                                                                    .font_weight(FontWeight::MEDIUM)
                                                                    .text_color(if is_cur {
                                                                        p.accent_text
                                                                    } else {
                                                                        p.text
                                                                    })
                                                                    .child(t.label()),
                                                            )
                                                            .on_click(cx.listener(
                                                                move |this, _, _, cx| {
                                                                    this.theme = t;
                                                                    this.persist_ui_prefs();
                                                                    cx.notify();
                                                                },
                                                            ))
                                                    }),
                                                )),
                                        ),
                                    )
                                    .child(
                                        settings_card(
                                            "Undo send",
                                            "Hold outgoing messages briefly so you can cancel and keep editing before they hit the outbox.",
                                            p,
                                        )
                                        .child(
                                            div()
                                                .flex()
                                                .items_center()
                                                .justify_between()
                                                .child(
                                                    div()
                                                        .text_size(px(13.0))
                                                        .font_weight(FontWeight::MEDIUM)
                                                        .text_color(p.text)
                                                        .child("Cancellation window"),
                                                )
                                                .child(select_trigger(
                                                    "settings-undo-select",
                                                    match self.undo_send_secs {
                                                        0 => "Off (send immediately)",
                                                        5 => "5 seconds",
                                                        10 => "10 seconds",
                                                        _ => "5 seconds",
                                                    },
                                                    self.is_select_open(
                                                        OpenSelect::SettingsUndoSend,
                                                    ),
                                                    p,
                                                    cx.listener(|this, ev, _, cx| {
                                                        this.toggle_select(
                                                            OpenSelect::SettingsUndoSend,
                                                            ev,
                                                            cx,
                                                        );
                                                    }),
                                                )),
                                        ),
                                    )
                                    .into_any_element(),

                                SettingsSection::Domains => div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(16.0))
                                    .child(
                                        settings_card(
                                            "Connected domains",
                                            "Domains synced from your Powerbox workspace.",
                                            p,
                                        )
                                        .children(self.state.domains.iter().map(|d| {
                                            div()
                                                .flex()
                                                .items_center()
                                                .justify_between()
                                                .py(px(8.0))
                                                .border_t_1()
                                                .border_color(p.border)
                                                .child(
                                                    div()
                                                        .flex()
                                                        .items_center()
                                                        .gap(px(8.0))
                                                        .child(
                                                            div()
                                                                .size(px(9.0))
                                                                .rounded_full()
                                                                .bg(hsla(
                                                                    hue_of(&d.name),
                                                                    0.65,
                                                                    0.52,
                                                                    1.0,
                                                                )),
                                                        )
                                                        .child(
                                                            div()
                                                                .text_size(px(13.5))
                                                                .font_weight(FontWeight::SEMIBOLD)
                                                                .text_color(p.text)
                                                                .child(d.name.clone()),
                                                        ),
                                                )
                                                .child(
                                                    div()
                                                        .px(px(8.0))
                                                        .py(px(2.5))
                                                        .rounded_full()
                                                        .bg(if d.catch_all {
                                                            p.soft
                                                        } else {
                                                            p.surface_2
                                                        })
                                                        .text_size(px(11.5))
                                                        .text_color(if d.catch_all {
                                                            p.accent_text
                                                        } else {
                                                            p.text_3
                                                        })
                                                        .child(if d.catch_all {
                                                            "Catch-all enabled"
                                                        } else {
                                                            "Named addresses only"
                                                        }),
                                                )
                                        })),
                                    )
                                    .child(
                                        settings_card(
                                            "Addresses & identities",
                                            "Active sender identities available in Compose.",
                                            p,
                                        )
                                        .children(self.state.addresses.iter().map(|a| {
                                            div()
                                                .flex()
                                                .items_center()
                                                .justify_between()
                                                .py(px(8.0))
                                                .border_t_1()
                                                .border_color(p.border)
                                                .child(
                                                    div()
                                                        .flex()
                                                        .flex_col()
                                                        .child(
                                                            div()
                                                                .text_size(px(13.0))
                                                                .font_weight(FontWeight::SEMIBOLD)
                                                                .text_color(p.text)
                                                                .child(a.address.clone()),
                                                        )
                                                        .when_some(
                                                            a.display_name.clone(),
                                                            |el, dn| {
                                                                el.child(
                                                                    div()
                                                                        .text_size(px(11.5))
                                                                        .text_color(p.text_3)
                                                                        .child(dn),
                                                                )
                                                            },
                                                        ),
                                                )
                                                .child(
                                                    div()
                                                        .text_size(px(11.5))
                                                        .text_color(if a.active {
                                                            p.success
                                                        } else {
                                                            p.text_3
                                                        })
                                                        .child(if a.active {
                                                            "Active"
                                                        } else {
                                                            "Paused"
                                                        }),
                                                )
                                        })),
                                    )
                                    .into_any_element(),

                                SettingsSection::Mail => settings_card(
                                    "Blocked senders",
                                    "Mail from blocked addresses or @domains goes straight to Trash.",
                                    p,
                                )
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap(px(8.0))
                                        .child(
                                            div()
                                                .id("new-block-input")
                                                .flex_1()
                                                .h(px(34.0))
                                                .px(px(11.0))
                                                .flex()
                                                .items_center()
                                                .rounded(px(9.0))
                                                .border_1()
                                                .border_color(if block_focused {
                                                    p.accent
                                                } else {
                                                    p.border
                                                })
                                                .bg(p.surface_2)
                                                .text_size(px(12.5))
                                                .cursor_text()
                                                .child(self.render_editable_field(
                                                    "block-pat-text",
                                                    TextTarget::NewBlockPattern,
                                                    &self.new_block_pattern,
                                                    "sender@domain.com or @domain.com",
                                                    p,
                                                    cx,
                                                ))
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.focus_input(TextTarget::NewBlockPattern);
                                                    cx.notify();
                                                })),
                                        )
                                        .child(
                                            div()
                                                .id("add-block-btn")
                                                .h(px(34.0))
                                                .px(px(14.0))
                                                .flex()
                                                .items_center()
                                                .rounded(px(9.0))
                                                .bg(p.accent)
                                                .text_size(px(12.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(p.on_accent)
                                                .cursor_pointer()
                                                .child("Block")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    let pat =
                                                        std::mem::take(&mut this.new_block_pattern);
                                                    let ran =
                                                        this.state.block_sender_pattern(&pat);
                                                    this.run_and_sync(ran, cx);
                                                })),
                                        ),
                                )
                                .children(self.state.blocked_senders.iter().map(|pat| {
                                    let p_unblock = pat.clone();
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .py(px(8.0))
                                        .border_t_1()
                                        .border_color(p.border)
                                        .child(
                                            div()
                                                .text_size(px(13.0))
                                                .text_color(p.text)
                                                .child(sanitize_display_text(pat)),
                                        )
                                        .child(
                                            div()
                                                .id(SharedString::from(format!("unblock-{pat}")))
                                                .px(px(9.0))
                                                .py(px(4.0))
                                                .rounded(px(8.0))
                                                .bg(p.surface_2)
                                                .hover(move |s| s.bg(p.hover))
                                                .text_size(px(12.0))
                                                .text_color(p.text_2)
                                                .cursor_pointer()
                                                .child("Unblock")
                                                .on_click(cx.listener(move |this, _, _, cx| {
                                                    let ran = this
                                                        .state
                                                        .unblock_sender_pattern(&p_unblock);
                                                    this.run_and_sync(ran, cx);
                                                })),
                                        )
                                }))
                                .into_any_element(),

                                SettingsSection::Server => settings_card(
                                    "Powerbox Cloud or Self-Hosted Server",
                                    "OAuth 2.0 + PKCE (S256), strict HTTPS enforcement for remote hosts, and macOS Keychain storage.",
                                    p,
                                )
                                .child(if let Some(host) = connected_host {
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .p(px(12.0))
                                        .rounded(px(11.0))
                                        .bg(p.side)
                                        .border_1()
                                        .border_color(p.border)
                                        .child(
                                            div()
                                                .flex()
                                                .items_center()
                                                .gap(px(8.0))
                                                .child(
                                                    div()
                                                        .size(px(8.0))
                                                        .rounded_full()
                                                        .bg(p.success),
                                                )
                                                .child(
                                                    div()
                                                        .text_size(px(13.0))
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(p.text)
                                                        .child(format!("Connected to {host}")),
                                                ),
                                        )
                                        .child(secondary_action_btn(
                                            "settings-sign-out",
                                            "icons/log-out.svg",
                                            "Sign out",
                                            p,
                                            cx.listener(|this, _, _, cx| {
                                                this.backend.send(BackendCommand::Disconnect);
                                                cx.notify();
                                            }),
                                        ))
                                        .into_any_element()
                                } else {
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap(px(8.0))
                                        .child(
                                            div()
                                                .id("connect-url-input")
                                                .flex_1()
                                                .h(px(36.0))
                                                .px(px(12.0))
                                                .flex()
                                                .items_center()
                                                .rounded(px(10.0))
                                                .border_1()
                                                .border_color(if url_focused {
                                                    p.accent
                                                } else {
                                                    p.border
                                                })
                                                .bg(p.surface_2)
                                                .text_size(px(13.0))
                                                .cursor_text()
                                                .child(self.render_editable_field(
                                                    "connect-url-text",
                                                    TextTarget::ConnectUrl,
                                                    &self.connect_url,
                                                    "https://app.powerbox.email",
                                                    p,
                                                    cx,
                                                ))
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.focus_input(TextTarget::ConnectUrl);
                                                    cx.notify();
                                                })),
                                        )
                                        .child(
                                            div()
                                                .id("connect-launch-btn")
                                                .h(px(36.0))
                                                .px(px(15.0))
                                                .flex()
                                                .items_center()
                                                .rounded(px(10.0))
                                                .bg(p.accent)
                                                .hover(move |s| s.bg(p.accent_hover))
                                                .text_size(px(12.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(p.on_accent)
                                                .cursor_pointer()
                                                .child("Sign in in browser")
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    let url = this.connect_url.trim().to_string();
                                                    if !url.is_empty() {
                                                        this.backend.send(
                                                            BackendCommand::ConnectBrowser {
                                                                server_url: url,
                                                            },
                                                        );
                                                        this.active_input = TextTarget::None;
                                                        cx.notify();
                                                    }
                                                })),
                                        )
                                        .into_any_element()
                                })
                                .into_any_element(),

                                SettingsSection::Shortcuts => settings_card(
                                    "Keyboard shortcuts",
                                    "Press ? anywhere to open quick help. Gmail-style Go-to chords start with g.",
                                    p,
                                )
                                .children(SHORTCUT_ROWS.iter().map(|&(keys, desc)| {
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .py(px(6.0))
                                        .border_t_1()
                                        .border_color(p.border)
                                        .child(
                                            div()
                                                .text_size(px(13.0))
                                                .text_color(p.text_2)
                                                .child(desc),
                                        )
                                        .child(
                                            div()
                                                .px(px(8.0))
                                                .py(px(2.5))
                                                .rounded(px(6.0))
                                                .bg(p.surface_2)
                                                .border_1()
                                                .border_color(p.border)
                                                .text_size(px(11.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(p.text)
                                                .child(keys),
                                        )
                                }))
                                .into_any_element(),
                            }),
                    ),
            )
    }

    fn render_toast(&self, p: Palette, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let bg = if p.dark { p.surface_2 } else { p.text };
        let fg = if p.dark { p.text } else { p.surface };

        // Pending Undo Send toast takes priority over regular triage toasts.
        if let Some(pending) = &self.state.pending_send {
            return Some(
                div()
                    .absolute()
                    .right(px(22.0))
                    .bottom(px(20.0))
                    .flex()
                    .items_center()
                    .gap(px(12.0))
                    .px(px(14.0))
                    .py(px(10.0))
                    .rounded(px(12.0))
                    .bg(bg)
                    .border_1()
                    .border_color(p.accent)
                    .shadow_md()
                    .child(
                        div()
                            .text_size(px(12.5))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(fg)
                            .child(format!(
                                "Sending to {} in {}s…",
                                pending.draft.to, pending.remaining_secs
                            )),
                    )
                    .child(
                        div()
                            .id("undo-send-btn")
                            .flex()
                            .items_center()
                            .gap(px(4.0))
                            .px(px(9.0))
                            .py(px(3.5))
                            .rounded(px(7.0))
                            .bg(p.accent)
                            .hover(move |s| s.bg(p.accent_hover))
                            .text_size(px(12.0))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(p.on_accent)
                            .cursor_pointer()
                            .child(icon("icons/undo.svg", 12.0, p.on_accent))
                            .child("Undo send")
                            .on_click(cx.listener(|this, _, _, cx| {
                                if this.state.undo_pending_send() {
                                    this.active_input = TextTarget::ComposeBody;
                                    cx.notify();
                                }
                            })),
                    )
                    .into_any_element(),
            );
        }

        let toast = self.state.toast.as_ref()?;
        let has_undo = toast.undo.is_some();

        Some(
            div()
                .absolute()
                .right(px(22.0))
                .bottom(px(20.0))
                .flex()
                .items_center()
                .gap(px(12.0))
                .px(px(14.0))
                .py(px(10.0))
                .rounded(px(12.0))
                .bg(bg)
                .border_1()
                .border_color(p.border_strong)
                .shadow_md()
                .child(
                    div()
                        .text_size(px(12.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(fg)
                        .child(toast.message.clone()),
                )
                .when(has_undo, |el| {
                    el.child(
                        div()
                            .id("toast-undo-btn")
                            .flex()
                            .items_center()
                            .gap(px(4.0))
                            .px(px(8.0))
                            .py(px(3.0))
                            .rounded(px(7.0))
                            .bg(p.accent)
                            .hover(move |s| s.bg(p.accent_hover))
                            .text_size(px(12.0))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(p.on_accent)
                            .cursor_pointer()
                            .child(icon("icons/undo.svg", 12.0, p.on_accent))
                            .child("Undo")
                            .on_click(cx.listener(|this, _, _, cx| {
                                let ran = this.state.undo_last();
                                this.run_and_sync(ran, cx);
                            })),
                    )
                })
                .child(
                    div()
                        .id("toast-dismiss-btn")
                        .flex()
                        .items_center()
                        .justify_center()
                        .size(px(22.0))
                        .rounded(px(6.0))
                        .cursor_pointer()
                        .child(icon("icons/x.svg", 12.0, fg))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.state.toast = None;
                            cx.notify();
                        })),
                )
                .into_any_element(),
        )
    }

    fn render_shortcuts_modal(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .id("shortcuts-backdrop")
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .bg(rgba(0x09090f77))
            .on_click(cx.listener(|this, _, _, cx| {
                this.show_shortcuts = false;
                cx.notify();
            }))
            .child(
                div()
                    .w(px(500.0))
                    .p(px(20.0))
                    .rounded(px(16.0))
                    .bg(p.surface)
                    .border_1()
                    .border_color(p.border)
                    .shadow_lg()
                    .flex()
                    .flex_col()
                    .gap(px(12.0))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .text_size(px(16.0))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(p.text)
                                    .child("Keyboard Shortcuts"),
                            )
                            .child(
                                div()
                                    .id("shortcuts-close")
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .size(px(26.0))
                                    .rounded(px(7.0))
                                    .cursor_pointer()
                                    .hover(move |s| s.bg(p.hover))
                                    .child(icon("icons/x.svg", 14.0, p.text_2))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.show_shortcuts = false;
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(5.0))
                            .children(SHORTCUT_ROWS.iter().map(|&(keys, desc)| {
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .py(px(2.5))
                                    .child(
                                        div()
                                            .text_size(px(12.5))
                                            .text_color(p.text_2)
                                            .child(desc),
                                    )
                                    .child(
                                        div()
                                            .px(px(8.0))
                                            .py(px(2.0))
                                            .rounded(px(6.0))
                                            .bg(p.surface_2)
                                            .border_1()
                                            .border_color(p.border)
                                            .text_size(px(11.0))
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(p.text)
                                            .child(keys),
                                    )
                            })),
                    ),
            )
    }

    fn handle_link_click(&mut self, raw_url: &str, cx: &mut Context<Self>) {
        let Some(safe_url) = validate_safe_url(raw_url) else {
            self.state.status = "Blocked unsafe link scheme".into();
            cx.notify();
            return;
        };
        if let Some(addr) = safe_url
            .strip_prefix("mailto:")
            .or_else(|| safe_url.strip_prefix("MAILTO:"))
        {
            let recipient = addr.split('?').next().unwrap_or(addr).trim().to_string();
            self.in_settings = false;
            self.state.open_compose();
            if let Some(c) = &mut self.state.compose {
                c.to = recipient;
            }
            self.focus_input(TextTarget::ComposeSubject);
            cx.notify();
            return;
        }
        self.pending_link = Some(safe_url);
        cx.notify();
    }

    fn render_editable_field(
        &self,
        id: &'static str,
        target: TextTarget,
        value: &str,
        placeholder: &'static str,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let focused = self.active_input == target;
        let is_placeholder = value.is_empty() && !focused;
        let (display, sel_range, caret_range) = if focused {
            if value.is_empty() {
                ("│".to_string(), None, Some(0.."│".len()))
            } else {
                self.input_cursor.render_focused(value)
            }
        } else if value.is_empty() {
            (placeholder.to_string(), None, None)
        } else {
            (value.to_string(), None, None)
        };

        let mut highlights = Vec::new();
        if let Some(r) = sel_range {
            let mut sel_bg: Hsla = p.accent.into();
            sel_bg.a = if p.dark { 0.42 } else { 0.24 };
            highlights.push((
                r,
                HighlightStyle {
                    background_color: Some(sel_bg),
                    ..Default::default()
                },
            ));
        }
        if let Some(r) = caret_range {
            let caret_fg: Hsla = p.accent.into();
            highlights.push((
                r,
                HighlightStyle {
                    color: Some(caret_fg),
                    font_weight: Some(FontWeight::BOLD),
                    ..Default::default()
                },
            ));
        }

        let mut styled = StyledText::new(SharedString::from(display));
        if !highlights.is_empty() {
            styled = styled.with_highlights(merge_highlights(highlights));
        }

        let layout_down = styled.layout().clone();
        let layout_move = styled.layout().clone();
        let text_down = value.to_string();
        let text_move = value.to_string();
        let cursor_snap_down = self.input_cursor;
        let cursor_snap_move = self.input_cursor;
        let was_focused = focused;

        div()
            .id(id)
            .w_full()
            .text_color(if is_placeholder { p.text_3 } else { p.text })
            .cursor_text()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, event: &MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.context_menu = None;
                    this.open_select = None;
                    this.selection = None;
                    this.active_input = target;
                    if text_down.is_empty() {
                        this.input_cursor = InputCursor::default();
                    } else {
                        let raw_idx = match layout_down.index_for_position(event.position) {
                            Ok(i) | Err(i) => i,
                        };
                        let idx = if was_focused {
                            cursor_snap_down.display_idx_to_text_idx(&text_down, raw_idx)
                        } else {
                            clamp_char_boundary(&text_down, raw_idx)
                        };
                        if event.click_count >= 3 {
                            this.input_cursor.select_all(&text_down);
                        } else if event.click_count == 2 {
                            let w = word_range_at(&text_down, idx);
                            this.input_cursor = InputCursor {
                                anchor: w.start,
                                head: w.end,
                                dragging: false,
                            };
                        } else {
                            this.input_cursor = InputCursor {
                                anchor: idx,
                                head: idx,
                                dragging: true,
                            };
                        }
                    }
                    cx.notify();
                }),
            )
            .on_mouse_move(cx.listener(move |this, event: &MouseMoveEvent, _, cx| {
                if this.active_input == target && this.input_cursor.dragging {
                    let raw_idx = match layout_move.index_for_position(event.position) {
                        Ok(i) | Err(i) => i,
                    };
                    let idx = cursor_snap_move.display_idx_to_text_idx(&text_move, raw_idx);
                    if this.input_cursor.head != idx {
                        this.input_cursor.head = idx;
                        cx.notify();
                    }
                }
            }))
            .child(styled)
    }

    #[allow(clippy::too_many_arguments)]
    fn render_compose_row(
        &self,
        id: &'static str,
        label: &'static str,
        target: TextTarget,
        value: &str,
        placeholder: &'static str,
        focused: bool,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        div()
            .id(id)
            .flex()
            .items_center()
            .gap(px(10.0))
            .px(px(16.0))
            .py(px(8.5))
            .border_b_1()
            .border_color(if focused { p.accent } else { p.border })
            .cursor_text()
            .on_click(cx.listener(move |this, _, _, cx| {
                this.focus_input(target);
                cx.notify();
            }))
            .child(
                div()
                    .w(px(54.0))
                    .text_size(px(12.5))
                    .text_color(p.text_3)
                    .child(label),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .text_size(px(13.0))
                    .child(self.render_editable_field(
                        match target {
                            TextTarget::ComposeTo => "compose-to-text",
                            TextTarget::ComposeCc => "compose-cc-text",
                            TextTarget::ComposeBcc => "compose-bcc-text",
                            TextTarget::ComposeSubject => "compose-subject-text",
                            _ => "compose-field-text",
                        },
                        target,
                        value,
                        placeholder,
                        p,
                        cx,
                    )),
            )
    }

    #[allow(clippy::too_many_arguments)]
    fn render_rich_selectable_text(
        &self,
        block_id: String,
        parsed: &ParsedEmailBody,
        font_size: f32,
        line_height: f32,
        color: Rgba,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let text = parsed.text.clone();
        let mut layers: Vec<(Range<usize>, HighlightStyle)> = Vec::new();
        for span in &parsed.spans {
            if span.range.start >= span.range.end || span.range.end > text.len() {
                continue;
            }
            let style = match &span.kind {
                RichSpanKind::Bold => HighlightStyle {
                    font_weight: Some(FontWeight::SEMIBOLD),
                    ..Default::default()
                },
                RichSpanKind::Heading => HighlightStyle {
                    font_weight: Some(FontWeight::BOLD),
                    ..Default::default()
                },
                RichSpanKind::Italic => HighlightStyle {
                    font_style: Some(FontStyle::Italic),
                    ..Default::default()
                },
                RichSpanKind::Code => {
                    let bg: Hsla = p.surface_2.into();
                    let fg: Hsla = p.accent_text.into();
                    HighlightStyle {
                        color: Some(fg),
                        background_color: Some(bg),
                        ..Default::default()
                    }
                }
                RichSpanKind::Link { .. } => {
                    let fg: Hsla = p.accent_text.into();
                    HighlightStyle {
                        color: Some(fg),
                        underline: Some(UnderlineStyle {
                            color: Some(fg),
                            thickness: px(1.0),
                            wavy: false,
                        }),
                        ..Default::default()
                    }
                }
            };
            layers.push((span.range.clone(), style));
        }

        if let Some(sel) = &self.selection
            && sel.block_id == block_id
            && let Some(range) = sel.range()
        {
            let mut sel_bg: Hsla = p.accent.into();
            sel_bg.a = if p.dark { 0.42 } else { 0.24 };
            layers.push((
                range,
                HighlightStyle {
                    background_color: Some(sel_bg),
                    ..Default::default()
                },
            ));
        }

        let mut styled = StyledText::new(SharedString::from(text.clone()));
        if !layers.is_empty() {
            styled = styled.with_highlights(merge_highlights(layers));
        }

        let layout_down = styled.layout().clone();
        let layout_move = styled.layout().clone();
        let layout_up = styled.layout().clone();
        let id_down = block_id.clone();
        let id_move = block_id.clone();
        let id_up = block_id.clone();
        let text_down = text.clone();
        let text_move = text.clone();
        let text_up = text;
        let parsed_up = parsed.clone();

        div()
            .id(SharedString::from(format!("sel-{block_id}")))
            .w_full()
            .text_size(px(font_size))
            .line_height(px(line_height))
            .text_color(color)
            .cursor_text()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, event: &MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.context_menu = None;
                    this.open_select = None;
                    let raw_idx = match layout_down.index_for_position(event.position) {
                        Ok(i) | Err(i) => i,
                    };
                    let idx = clamp_char_boundary(&text_down, raw_idx);
                    if event.click_count >= 3 {
                        this.selection = Some(TextSelection {
                            block_id: id_down.clone(),
                            text: text_down.clone(),
                            anchor: 0,
                            head: text_down.len(),
                            dragging: false,
                        });
                    } else if event.click_count == 2 {
                        let word = word_range_at(&text_down, idx);
                        this.selection = Some(TextSelection {
                            block_id: id_down.clone(),
                            text: text_down.clone(),
                            anchor: word.start,
                            head: word.end,
                            dragging: false,
                        });
                    } else {
                        this.selection = Some(TextSelection {
                            block_id: id_down.clone(),
                            text: text_down.clone(),
                            anchor: idx,
                            head: idx,
                            dragging: true,
                        });
                    }
                    cx.notify();
                }),
            )
            .on_mouse_move(cx.listener(move |this, event: &MouseMoveEvent, _, cx| {
                if let Some(sel) = &mut this.selection
                    && sel.dragging
                    && sel.block_id == id_move
                {
                    let raw_idx = match layout_move.index_for_position(event.position) {
                        Ok(i) | Err(i) => i,
                    };
                    let idx = clamp_char_boundary(&text_move, raw_idx);
                    if sel.head != idx {
                        sel.head = idx;
                        cx.notify();
                    }
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(move |this, event: &MouseUpEvent, _, cx| {
                    let was_click = this
                        .selection
                        .as_ref()
                        .map(|s| s.block_id == id_up && s.range().is_none())
                        .unwrap_or(false);
                    if let Some(sel) = &mut this.selection
                        && sel.dragging
                    {
                        sel.dragging = false;
                    }
                    if was_click {
                        let raw_idx = match layout_up.index_for_position(event.position) {
                            Ok(i) | Err(i) => i,
                        };
                        let idx = clamp_char_boundary(&text_up, raw_idx);
                        if let Some(url) = parsed_up.link_at_index(idx) {
                            let u = url.to_string();
                            this.handle_link_click(&u, cx);
                            return;
                        }
                    }
                    cx.notify();
                }),
            )
            .child(styled)
    }

    fn render_link_confirm_modal(
        &self,
        url: &str,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let domain = extract_url_domain(url);
        let url_open = url.to_string();
        let url_copy = url.to_string();
        let url_display = sanitize_display_text(url);
        div()
            .id("link-confirm-backdrop")
            .absolute()
            .inset_0()
            .bg(rgba(0x0b0b1280))
            .flex()
            .items_center()
            .justify_center()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    this.pending_link = None;
                    cx.notify();
                }),
            )
            .child(
                div()
                    .id("link-confirm-card")
                    .w(px(460.0))
                    .p(px(20.0))
                    .rounded(px(16.0))
                    .bg(p.surface)
                    .border_1()
                    .border_color(p.border_strong)
                    .shadow_lg()
                    .flex()
                    .flex_col()
                    .gap(px(12.0))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .child(icon("icons/external-link.svg", 16.0, p.accent_text))
                            .child(
                                div()
                                    .text_size(px(15.0))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(p.text)
                                    .child(format!("Open external link to {domain}?")),
                            ),
                    )
                    .child(
                        div()
                            .px(px(12.0))
                            .py(px(9.0))
                            .rounded(px(10.0))
                            .bg(p.side)
                            .border_1()
                            .border_color(p.border)
                            .text_size(px(12.0))
                            .text_color(p.text_2)
                            .child(url_display),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_end()
                            .gap(px(8.0))
                            .child(
                                div()
                                    .id("link-confirm-cancel")
                                    .px(px(12.0))
                                    .py(px(7.0))
                                    .rounded(px(9.0))
                                    .bg(p.surface_2)
                                    .hover(move |s| s.bg(p.hover))
                                    .text_size(px(12.5))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(p.text_2)
                                    .cursor_pointer()
                                    .child("Cancel")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.pending_link = None;
                                        cx.notify();
                                    })),
                            )
                            .child(
                                div()
                                    .id("link-confirm-copy")
                                    .flex()
                                    .items_center()
                                    .gap(px(5.0))
                                    .px(px(12.0))
                                    .py(px(7.0))
                                    .rounded(px(9.0))
                                    .border_1()
                                    .border_color(p.border)
                                    .bg(p.surface)
                                    .hover(move |s| s.bg(p.hover))
                                    .text_size(px(12.5))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(p.text)
                                    .cursor_pointer()
                                    .child(icon("icons/copy.svg", 13.0, p.text_2))
                                    .child("Copy URL")
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.pending_link = None;
                                        cx.write_to_clipboard(ClipboardItem::new_string(
                                            url_copy.clone(),
                                        ));
                                        this.state.status = "Copied link URL".into();
                                        cx.notify();
                                    })),
                            )
                            .child(
                                div()
                                    .id("link-confirm-open")
                                    .flex()
                                    .items_center()
                                    .gap(px(6.0))
                                    .px(px(14.0))
                                    .py(px(7.0))
                                    .rounded(px(9.0))
                                    .bg(p.accent)
                                    .hover(move |s| s.bg(p.accent_hover))
                                    .text_size(px(12.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(p.on_accent)
                                    .cursor_pointer()
                                    .child(icon("icons/external-link.svg", 13.0, p.on_accent))
                                    .child("Open in Browser")
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.pending_link = None;
                                        match validate_safe_url(&url_open)
                                            .ok_or_else(|| "Blocked unsafe URL".to_string())
                                            .and_then(|u| open_in_browser(&u))
                                        {
                                            Ok(()) => {
                                                this.state.status =
                                                    format!("Opened {domain} in browser");
                                            }
                                            Err(err) => {
                                                this.state.status = err;
                                            }
                                        }
                                        cx.notify();
                                    })),
                            ),
                    ),
            )
    }

    fn is_select_open(&self, which: OpenSelect) -> bool {
        matches!(self.open_select, Some((cur, _)) if cur == which)
    }

    fn toggle_select(
        &mut self,
        which: OpenSelect,
        event: &gpui::ClickEvent,
        cx: &mut Context<Self>,
    ) {
        self.context_menu = None;
        if self.is_select_open(which) {
            self.open_select = None;
        } else {
            self.open_select = Some((which, event.position()));
        }
        cx.notify();
    }

    fn render_select_popover(
        &self,
        which: OpenSelect,
        anchor: Point<Pixels>,
        window: &Window,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let title = match which {
            OpenSelect::Scope => "Filter inbox",
            OpenSelect::Assignee => "Assign conversation",
            OpenSelect::ComposeFrom => "Send from",
            OpenSelect::SettingsTheme => "Color theme",
            OpenSelect::SettingsUndoSend => "Undo send delay",
        };
        let vp = window.viewport_size();
        let panel_w = 250.0_f32;
        let panel_h = 260.0_f32;
        let raw_x: f32 = anchor.x.into();
        let raw_y: f32 = anchor.y.into();
        let max_x: f32 = (f32::from(vp.width) - panel_w - 12.0).max(12.0);
        let max_y: f32 = (f32::from(vp.height) - panel_h - 12.0).max(12.0);
        let left = (raw_x - 24.0).clamp(12.0, max_x);
        let top = (raw_y + 18.0).clamp(12.0, max_y);

        let mut panel = div()
            .id("select-popover-panel")
            .absolute()
            .left(px(left))
            .top(px(top))
            .w(px(250.0))
            .py(px(6.0))
            .rounded(px(12.0))
            .bg(p.surface)
            .border_1()
            .border_color(p.border_strong)
            .shadow_lg()
            .flex()
            .flex_col()
            .gap(px(2.0))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(
                div()
                    .px(px(12.0))
                    .py(px(4.0))
                    .text_size(px(11.0))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(p.text_3)
                    .child(title),
            );

        match which {
            OpenSelect::Scope => {
                let active_scope = self.state.scope.clone();
                panel = panel.child(select_option_row(
                    "opt-scope-all",
                    "All inboxes",
                    None,
                    active_scope.is_none(),
                    p,
                    cx.listener(|this, _, _, cx| {
                        this.open_select = None;
                        this.state.set_scope(None);
                        this.emit_presence();
                        cx.notify();
                    }),
                ));
                for d in &self.state.domains {
                    let scope_val = format!("@{}", d.name);
                    let selected = active_scope.as_deref() == Some(scope_val.as_str());
                    let label = format!("All @{}", d.name);
                    panel = panel.child(select_option_row(
                        SharedString::from(format!("opt-scope-dom-{}", d.name)),
                        label,
                        None,
                        selected,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.open_select = None;
                            this.state.set_scope(Some(scope_val.clone()));
                            this.emit_presence();
                            cx.notify();
                        }),
                    ));
                }
                for addr in &self.state.addresses {
                    let val = addr.address.clone();
                    let selected = active_scope.as_deref() == Some(val.as_str());
                    panel = panel.child(select_option_row(
                        SharedString::from(format!("opt-scope-addr-{val}")),
                        val.clone(),
                        addr.display_name.clone(),
                        selected,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.open_select = None;
                            this.state.set_scope(Some(val.clone()));
                            this.emit_presence();
                            cx.notify();
                        }),
                    ));
                }
            }
            OpenSelect::Assignee => {
                let current = self
                    .state
                    .selected_conversation()
                    .and_then(|c| c.assignee.clone());
                let me = self.state.actor_email.clone();
                panel = panel
                    .child(select_option_row(
                        "opt-assign-none",
                        "Unassigned",
                        None,
                        current.is_none(),
                        p,
                        cx.listener(|this, _, _, cx| {
                            this.open_select = None;
                            let ran = this.state.unassign_selected();
                            this.run_and_sync(ran, cx);
                        }),
                    ))
                    .child(select_option_row(
                        "opt-assign-me",
                        format!("{} (me)", me.split('@').next().unwrap_or("Me")),
                        Some(me.clone()),
                        current
                            .as_deref()
                            .map(|c| c.eq_ignore_ascii_case(&me))
                            .unwrap_or(false),
                        p,
                        cx.listener(|this, _, _, cx| {
                            this.open_select = None;
                            let ran = this.state.assign_to_me();
                            this.run_and_sync(ran, cx);
                        }),
                    ))
                    .child(select_option_row(
                        "opt-assign-priya",
                        "Priya Patel",
                        Some("priya@acme.dev".into()),
                        current
                            .as_deref()
                            .map(|c| c.eq_ignore_ascii_case("priya@acme.dev"))
                            .unwrap_or(false),
                        p,
                        cx.listener(|this, _, _, cx| {
                            this.open_select = None;
                            let ran = this
                                .state
                                .run_selected_action("assign", Some("priya@acme.dev".into()));
                            this.run_and_sync(ran, cx);
                        }),
                    ));
            }
            OpenSelect::ComposeFrom => {
                let current_from = self
                    .state
                    .compose
                    .as_ref()
                    .map(|c| c.from.clone())
                    .unwrap_or_default();
                for addr in self.state.addresses.iter().filter(|a| a.active) {
                    let val = addr.address.clone();
                    let selected = current_from.eq_ignore_ascii_case(&val);
                    panel = panel.child(select_option_row(
                        SharedString::from(format!("opt-from-{val}")),
                        val.clone(),
                        addr.display_name.clone(),
                        selected,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.open_select = None;
                            if let Some(c) = &mut this.state.compose {
                                c.from = val.clone();
                            }
                            cx.notify();
                        }),
                    ));
                }
            }
            OpenSelect::SettingsTheme => {
                for t in ThemeId::ALL {
                    panel = panel.child(select_option_row(
                        SharedString::from(format!("opt-theme-{}", t.key())),
                        t.label(),
                        None,
                        self.theme == t,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.open_select = None;
                            this.theme = t;
                            this.persist_ui_prefs();
                            cx.notify();
                        }),
                    ));
                }
            }
            OpenSelect::SettingsUndoSend => {
                for (secs, label) in [
                    (0u8, "Off (send immediately)"),
                    (5u8, "5 seconds"),
                    (10u8, "10 seconds"),
                ] {
                    panel = panel.child(select_option_row(
                        SharedString::from(format!("opt-undo-{secs}")),
                        label,
                        None,
                        self.undo_send_secs == secs,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.open_select = None;
                            this.undo_send_secs = secs;
                            this.persist_ui_prefs();
                            cx.notify();
                        }),
                    ));
                }
            }
        }

        div()
            .id("select-popover-backdrop")
            .absolute()
            .inset_0()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    this.open_select = None;
                    cx.notify();
                }),
            )
            .child(panel)
    }

    fn render_context_menu(
        &self,
        menu: &ContextMenuState,
        window: &Window,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let vp = window.viewport_size();
        let menu_w = 236.0_f32;
        let menu_h = 370.0_f32;
        let raw_x: f32 = menu.position.x.into();
        let raw_y: f32 = menu.position.y.into();
        let max_x: f32 = (f32::from(vp.width) - menu_w - 12.0).max(12.0);
        let max_y: f32 = (f32::from(vp.height) - menu_h - 12.0).max(12.0);
        let left = raw_x.clamp(12.0, max_x);
        let top = raw_y.clamp(12.0, max_y);

        let mut card = div()
            .id("context-menu-card")
            .absolute()
            .left(px(left))
            .top(px(top))
            .w(px(menu_w))
            .py(px(6.0))
            .rounded(px(12.0))
            .bg(p.surface)
            .border_1()
            .border_color(p.border_strong)
            .shadow_lg()
            .flex()
            .flex_col()
            .gap(px(1.0))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());

        match &menu.target {
            ContextTarget::Conversation {
                index,
                thread_id,
                sender,
                unread,
                starred,
                muted,
                assigned_to_me,
            } => {
                let idx = *index;
                let sender_block = sender.clone();
                let is_unread = *unread;
                let is_starred = *starred;
                let is_muted = *muted;
                let is_assigned = *assigned_to_me;
                let _ = thread_id;
                let is_trash = self.state.folder == FolderTab::Trash;
                let is_quarantine = self.state.folder == FolderTab::Quarantine;

                if is_trash {
                    card = card
                        .child(ctx_menu_row(
                            "ctx-restore",
                            "icons/rotate-ccw.svg",
                            "Restore to Inbox",
                            None,
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let ran = this.state.run_selected_action("restore", None);
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-del-forever",
                            "icons/trash.svg",
                            "Delete forever",
                            None,
                            true,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                this.confirm_delete_forever = true;
                                cx.notify();
                            }),
                        ));
                } else if is_quarantine {
                    card = card
                        .child(ctx_menu_row(
                            "ctx-not-spam",
                            "icons/rotate-ccw.svg",
                            "Not spam (move to Inbox)",
                            None,
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let ran = this.state.run_selected_action("notSpam", None);
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-del-q",
                            "icons/trash.svg",
                            "Delete forever",
                            None,
                            true,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                this.confirm_delete_forever = true;
                                cx.notify();
                            }),
                        ));
                } else {
                    card = card
                        .child(ctx_menu_row(
                            "ctx-reply",
                            "icons/reply.svg",
                            "Reply",
                            Some("r"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                this.state.open_reply_mode("reply");
                                this.active_input = TextTarget::ComposeBody;
                                this.emit_presence();
                                cx.notify();
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-reply-all",
                            "icons/reply-all.svg",
                            "Reply all",
                            Some("⇧R"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                this.state.open_reply_mode("replyAll");
                                this.active_input = TextTarget::ComposeBody;
                                this.emit_presence();
                                cx.notify();
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-forward",
                            "icons/forward.svg",
                            "Forward",
                            Some("f"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                this.state.open_reply_mode("forward");
                                this.active_input = TextTarget::ComposeTo;
                                this.emit_presence();
                                cx.notify();
                            }),
                        ))
                        .child(div().h(px(1.0)).my(px(4.0)).mx(px(8.0)).bg(p.border))
                        .child(ctx_menu_row(
                            "ctx-archive",
                            "icons/archive.svg",
                            if self.state.folder == FolderTab::Archive {
                                "Move to Inbox"
                            } else {
                                "Archive"
                            },
                            Some("e"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let act = if this.state.folder == FolderTab::Archive {
                                    "inbox"
                                } else {
                                    "archive"
                                };
                                let ran = this.state.run_selected_action(act, None);
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-unread",
                            if is_unread {
                                "icons/mail-open.svg"
                            } else {
                                "icons/mail.svg"
                            },
                            if is_unread {
                                "Mark as read"
                            } else {
                                "Mark as unread"
                            },
                            Some("u"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let ran = this.state.toggle_unread();
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-star",
                            if is_starred {
                                "icons/star-filled.svg"
                            } else {
                                "icons/star.svg"
                            },
                            if is_starred { "Remove star" } else { "Add star" },
                            Some("s"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let ran = this.state.toggle_star();
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-snooze",
                            "icons/clock.svg",
                            "Snooze…",
                            Some("h"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                this.show_snooze = true;
                                this.show_labels = false;
                                cx.notify();
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-labels",
                            "icons/tag.svg",
                            "Labels…",
                            Some("l"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                this.show_labels = true;
                                this.show_snooze = false;
                                this.active_input = TextTarget::NewLabel;
                                cx.notify();
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-mute",
                            "icons/bell-off.svg",
                            if is_muted { "Unmute" } else { "Mute" },
                            Some("m"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let ran = this.state.toggle_mute();
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-assign",
                            if is_assigned {
                                "icons/user-check.svg"
                            } else {
                                "icons/user-plus.svg"
                            },
                            if is_assigned {
                                "Unassign"
                            } else {
                                "Assign to me"
                            },
                            Some("a"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let ran = if is_assigned {
                                    this.state.unassign_selected()
                                } else {
                                    this.state.assign_to_me()
                                };
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(div().h(px(1.0)).my(px(4.0)).mx(px(8.0)).bg(p.border))
                        .child(ctx_menu_row(
                            "ctx-spam",
                            "icons/shield-alert.svg",
                            "Report spam",
                            Some("!"),
                            false,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let ran = this.state.run_selected_action("spam", None);
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-block",
                            "icons/ban.svg",
                            "Block sender",
                            None,
                            true,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                let ran = this.state.block_sender_pattern(&sender_block);
                                this.run_and_sync(ran, cx);
                            }),
                        ))
                        .child(ctx_menu_row(
                            "ctx-trash",
                            "icons/trash.svg",
                            "Move to Trash",
                            Some("⌫"),
                            true,
                            p,
                            cx.listener(move |this, _, _, cx| {
                                this.context_menu = None;
                                this.state.select_index(idx);
                                let ran = this.state.run_selected_action("trash", None);
                                this.run_and_sync(ran, cx);
                            }),
                        ));
                }
            }
            ContextTarget::Message {
                message_id,
                sender,
                body,
            } => {
                let selected_copy = self
                    .selection
                    .as_ref()
                    .and_then(TextSelection::selected_str)
                    .map(ToString::to_string);
                let body_copy = body.clone();
                let sender_copy = sender.clone();
                let sender_block = sender.clone();
                let hdr_id = message_id.clone();

                if let Some(sel_text) = selected_copy {
                    card = card.child(ctx_menu_row(
                        "ctx-copy-sel",
                        "icons/copy.svg",
                        "Copy selection",
                        Some("⌘C"),
                        false,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.context_menu = None;
                            cx.write_to_clipboard(ClipboardItem::new_string(sel_text.clone()));
                            this.state.status = "Copied selected text".into();
                            cx.notify();
                        }),
                    ));
                }
                card = card
                    .child(ctx_menu_row(
                        "ctx-copy-body",
                        "icons/copy.svg",
                        "Copy message text",
                        None,
                        false,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.context_menu = None;
                            cx.write_to_clipboard(ClipboardItem::new_string(body_copy.clone()));
                            this.state.status = "Copied message text".into();
                            cx.notify();
                        }),
                    ))
                    .child(ctx_menu_row(
                        "ctx-copy-sender",
                        "icons/mail.svg",
                        "Copy sender email",
                        None,
                        false,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.context_menu = None;
                            cx.write_to_clipboard(ClipboardItem::new_string(sender_copy.clone()));
                            this.state.status = "Copied sender email".into();
                            cx.notify();
                        }),
                    ))
                    .child(div().h(px(1.0)).my(px(4.0)).mx(px(8.0)).bg(p.border))
                    .child(ctx_menu_row(
                        "ctx-msg-reply",
                        "icons/reply.svg",
                        "Reply",
                        Some("r"),
                        false,
                        p,
                        cx.listener(|this, _, _, cx| {
                            this.context_menu = None;
                            this.state.open_reply_mode("reply");
                            this.active_input = TextTarget::ComposeBody;
                            this.emit_presence();
                            cx.notify();
                        }),
                    ))
                    .child(ctx_menu_row(
                        "ctx-msg-fwd",
                        "icons/forward.svg",
                        "Forward",
                        Some("f"),
                        false,
                        p,
                        cx.listener(|this, _, _, cx| {
                            this.context_menu = None;
                            this.state.open_reply_mode("forward");
                            this.active_input = TextTarget::ComposeTo;
                            this.emit_presence();
                            cx.notify();
                        }),
                    ))
                    .child(ctx_menu_row(
                        "ctx-msg-hdrs",
                        "icons/code.svg",
                        "Toggle message details",
                        None,
                        false,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.context_menu = None;
                            this.state.toggle_headers_expanded(&hdr_id);
                            cx.notify();
                        }),
                    ))
                    .child(div().h(px(1.0)).my(px(4.0)).mx(px(8.0)).bg(p.border))
                    .child(ctx_menu_row(
                        "ctx-msg-block",
                        "icons/ban.svg",
                        "Block sender",
                        None,
                        true,
                        p,
                        cx.listener(move |this, _, _, cx| {
                            this.context_menu = None;
                            let ran = this.state.block_sender_pattern(&sender_block);
                            this.run_and_sync(ran, cx);
                        }),
                    ));
            }
        }

        div()
            .id("context-menu-backdrop")
            .absolute()
            .inset_0()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    this.context_menu = None;
                    cx.notify();
                }),
            )
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(|this, _, _, cx| {
                    this.context_menu = None;
                    cx.notify();
                }),
            )
            .child(card)
    }
}

const SHORTCUT_ROWS: &[(&str, &str)] = &[
    ("j / k", "Next / previous thread"),
    ("x", "Select / unselect thread for bulk action"),
    ("e", "Archive conversation"),
    ("⌫", "Move to Trash"),
    ("!", "Report spam (Quarantine)"),
    ("s / u / m", "Star / Unread / Mute"),
    ("h / l", "Snooze / Edit labels"),
    ("a / ⇧A", "Assign to me / unassign"),
    ("c / r / ⇧R / f", "Compose / Reply / Reply all / Forward"),
    ("⌘S / ⌘↵", "Save draft / Send message"),
    ("z", "Undo last action (or Undo send)"),
    ("g then i / s / t / d / a / q", "Go to Inbox / Starred / Sent / Drafts / Archive / Quarantine"),
    ("g then ,  or  ⌘,", "Open Settings"),
    ("/ or ⌘K", "Focus FTS5 search"),
    ("[  /  ⌘⇧D", "Collapse sidebar / Toggle Dark mode"),
];

fn settings_card(title: &'static str, subtitle: &'static str, p: Palette) -> gpui::Div {
    div()
        .p(px(18.0))
        .rounded(px(15.0))
        .bg(p.surface)
        .border_1()
        .border_color(p.border)
        .flex()
        .flex_col()
        .gap(px(12.0))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(3.0))
                .child(
                    div()
                        .text_size(px(15.0))
                        .font_weight(FontWeight::BOLD)
                        .text_color(p.text)
                        .child(title),
                )
                .child(
                    div()
                        .text_size(px(12.5))
                        .text_color(p.text_3)
                        .child(subtitle),
                ),
        )
}

fn mode_pill(
    id: &'static str,
    label: &'static str,
    active: bool,
    p: Palette,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px(px(12.0))
        .py(px(5.0))
        .rounded(px(8.0))
        .cursor_pointer()
        .bg(if active { p.accent } else { p.surface_2 })
        .text_size(px(12.0))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(if active { p.on_accent } else { p.text_2 })
        .child(label)
        .on_click(on_click)
}

/// Flattens potentially overlapping highlight layers into sorted, non-overlapping runs
/// required by GPUI's `StyledText::with_highlights`.
fn merge_highlights(layers: Vec<(Range<usize>, HighlightStyle)>) -> Vec<(Range<usize>, HighlightStyle)> {
    let mut pts = Vec::with_capacity(layers.len() * 2);
    for (r, _) in &layers {
        if r.start < r.end {
            pts.push(r.start);
            pts.push(r.end);
        }
    }
    pts.sort_unstable();
    pts.dedup();
    let mut out = Vec::new();
    for pair in pts.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if a >= b {
            continue;
        }
        let mut combined = HighlightStyle::default();
        let mut any = false;
        for (r, st) in &layers {
            if r.start <= a && b <= r.end {
                any = true;
                if st.color.is_some() {
                    combined.color = st.color;
                }
                if st.font_weight.is_some() {
                    combined.font_weight = st.font_weight;
                }
                if st.font_style.is_some() {
                    combined.font_style = st.font_style;
                }
                if st.background_color.is_some() {
                    combined.background_color = st.background_color;
                }
                if st.underline.is_some() {
                    combined.underline = st.underline;
                }
                if st.strikethrough.is_some() {
                    combined.strikethrough = st.strikethrough;
                }
            }
        }
        if any {
            out.push((a..b, combined));
        }
    }
    out
}

fn bulk_icon_btn(
    id: &'static str,
    icon_name: &'static str,
    p: Palette,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .flex()
        .items_center()
        .justify_center()
        .size(px(26.0))
        .rounded(px(7.0))
        .cursor_pointer()
        .hover(move |s| s.bg(p.soft_strong))
        .child(icon(icon_name, 13.5, p.accent_text))
        .on_click(on_click)
}

fn avatar_circle(seed: &str, size_px: f32, dark: bool) -> impl IntoElement {
    let (bg, fg) = avatar_colors(seed, dark);
    let label = initials(seed);
    let font_size = (size_px * 0.37).max(10.0);
    div()
        .flex()
        .items_center()
        .justify_center()
        .size(px(size_px))
        .rounded_full()
        .flex_shrink_0()
        .bg(bg)
        .text_color(fg)
        .text_size(px(font_size))
        .font_weight(FontWeight::SEMIBOLD)
        .child(label)
}

fn icon_toolbar_btn(
    id: &'static str,
    icon_name: &'static str,
    label: Option<&'static str>,
    active: bool,
    p: Palette,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    let icon_color: Rgba = if active {
        if icon_name == "icons/star-filled.svg" {
            p.star
        } else {
            p.accent_text
        }
    } else {
        p.text_2
    };
    div()
        .id(id)
        .flex()
        .items_center()
        .justify_center()
        .gap(px(5.0))
        .h(px(30.0))
        .px(px(if label.is_some() { 9.0 } else { 7.5 }))
        .rounded(px(8.0))
        .cursor_pointer()
        .bg(if active { p.soft } else { p.surface })
        .hover(move |s| s.bg(if active { p.soft_strong } else { p.hover }))
        .child(icon(icon_name, 14.5, icon_color))
        .when_some(label, |el, text| {
            el.child(
                div()
                    .text_size(px(12.0))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(if active { p.accent_text } else { p.text_2 })
                    .child(text),
            )
        })
        .on_click(on_click)
}

fn select_trigger(
    id: &'static str,
    label: &str,
    open: bool,
    p: Palette,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .flex()
        .items_center()
        .gap(px(5.0))
        .h(px(28.0))
        .px(px(9.0))
        .rounded(px(8.0))
        .border_1()
        .border_color(if open { p.accent } else { p.border })
        .bg(if open { p.soft } else { p.surface })
        .hover(move |s| s.bg(if open { p.soft } else { p.hover }))
        .text_size(px(12.0))
        .font_weight(FontWeight::MEDIUM)
        .text_color(if open { p.accent_text } else { p.text })
        .cursor_pointer()
        .child(label.to_string())
        .child(icon(
            "icons/chevron-down.svg",
            12.0,
            if open { p.accent_text } else { p.text_3 },
        ))
        .on_click(on_click)
}

fn select_option_row(
    id: impl Into<gpui::ElementId>,
    label: impl Into<String>,
    sub: Option<String>,
    selected: bool,
    p: Palette,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .flex()
        .items_center()
        .justify_between()
        .gap(px(8.0))
        .mx(px(5.0))
        .px(px(9.0))
        .py(px(7.0))
        .rounded(px(8.0))
        .cursor_pointer()
        .bg(if selected { p.soft } else { p.surface })
        .hover(move |s| s.bg(if selected { p.soft } else { p.hover }))
        .child(
            div()
                .flex()
                .flex_col()
                .min_w_0()
                .child(
                    div()
                        .text_size(px(12.5))
                        .font_weight(if selected {
                            FontWeight::SEMIBOLD
                        } else {
                            FontWeight::MEDIUM
                        })
                        .text_color(if selected { p.accent_text } else { p.text })
                        .truncate()
                        .child(label.into()),
                )
                .when_some(sub, |el, s| {
                    el.child(
                        div()
                            .text_size(px(11.0))
                            .text_color(p.text_3)
                            .truncate()
                            .child(s),
                    )
                }),
        )
        .when(selected, |el| {
            el.child(icon("icons/check.svg", 13.0, p.accent_text))
        })
        .on_click(on_click)
}

fn ctx_menu_row(
    id: &'static str,
    icon_name: &'static str,
    label: &'static str,
    shortcut: Option<&'static str>,
    danger: bool,
    p: Palette,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    let fg = if danger { p.danger } else { p.text };
    let icon_fg = if danger { p.danger } else { p.text_2 };
    div()
        .id(id)
        .flex()
        .items_center()
        .justify_between()
        .mx(px(5.0))
        .px(px(9.0))
        .py(px(6.5))
        .rounded(px(8.0))
        .cursor_pointer()
        .hover(move |s| s.bg(p.hover))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(9.0))
                .child(icon(icon_name, 14.0, icon_fg))
                .child(
                    div()
                        .text_size(px(12.5))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(fg)
                        .child(label),
                ),
        )
        .when_some(shortcut, |el, key| {
            el.child(
                div()
                    .text_size(px(11.0))
                    .text_color(p.text_3)
                    .child(key),
            )
        })
        .on_click(on_click)
}

fn secondary_action_btn(
    id: &'static str,
    icon_name: &'static str,
    label: &'static str,
    p: Palette,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .flex()
        .items_center()
        .gap(px(6.0))
        .h(px(34.0))
        .px(px(13.0))
        .rounded(px(10.0))
        .border_1()
        .border_color(p.border)
        .bg(p.surface)
        .hover(move |s| s.bg(p.hover))
        .text_size(px(12.5))
        .font_weight(FontWeight::MEDIUM)
        .text_color(p.text)
        .cursor_pointer()
        .child(icon(icon_name, 13.5, p.text_2))
        .child(label)
        .on_click(on_click)
}

impl Focusable for PowerboxApp {
    fn focus_handle(&self, _cx: &gpui::App) -> FocusHandle {
        self.focus_handle.clone()
    }
}

impl Render for PowerboxApp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::resolve(self.theme, self.dark_mode);
        let toast = self.render_toast(p, cx);
        let select_overlay = self
            .open_select
            .map(|(which, anchor)| self.render_select_popover(which, anchor, window, p, cx));
        let context_overlay = self
            .context_menu
            .as_ref()
            .map(|menu| self.render_context_menu(menu, window, p, cx));
        let link_overlay = self
            .pending_link
            .as_deref()
            .map(|u| self.render_link_confirm_modal(u, p, cx));

        div()
            .relative()
            .key_context(if self.active_input == TextTarget::None {
                "MailView"
            } else {
                "TextInput"
            })
            .track_focus(&self.focus_handle)
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _: &MouseUpEvent, _, cx| {
                    let mut changed = false;
                    if let Some(sel) = &mut this.selection
                        && sel.dragging
                    {
                        sel.dragging = false;
                        changed = true;
                    }
                    if this.input_cursor.dragging {
                        this.input_cursor.dragging = false;
                        changed = true;
                    }
                    if changed {
                        cx.notify();
                    }
                }),
            )
            .on_key_down(cx.listener(Self::handle_key_down))
            .on_action(cx.listener(|this, _: &NextThread, _, cx| {
                this.state.select_next();
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &PrevThread, _, cx| {
                this.state.select_prev();
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleCheckSelected, _, cx| {
                this.state.toggle_check_selected();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ArchiveThread, _, cx| {
                let ran = if !this.state.checked_threads.is_empty() {
                    this.state.run_bulk_action("archive")
                } else {
                    this.state.run_selected_action("archive", None)
                };
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &TrashThread, _, cx| {
                let ran = if !this.state.checked_threads.is_empty() {
                    this.state.run_bulk_action("trash")
                } else {
                    this.state.run_selected_action("trash", None)
                };
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &ReportSpam, _, cx| {
                let ran = if !this.state.checked_threads.is_empty() {
                    this.state.run_bulk_action("spam")
                } else {
                    this.state.run_selected_action("spam", None)
                };
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &ToggleStar, _, cx| {
                let ran = this.state.toggle_star();
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &ToggleUnread, _, cx| {
                let ran = this.state.toggle_unread();
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &ToggleMute, _, cx| {
                let ran = this.state.toggle_mute();
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &AssignMe, _, cx| {
                let ran = this.state.assign_to_me();
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &UnassignThread, _, cx| {
                let ran = this.state.unassign_selected();
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &OpenCompose, _, cx| {
                this.in_settings = false;
                this.state.open_compose();
                this.focus_input(TextTarget::ComposeTo);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &OpenReply, _, cx| {
                this.in_settings = false;
                this.state.open_reply_mode("reply");
                this.focus_input(TextTarget::ComposeBody);
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ReplyAll, _, cx| {
                this.in_settings = false;
                this.state.open_reply_mode("replyAll");
                this.focus_input(TextTarget::ComposeBody);
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ForwardThread, _, cx| {
                this.in_settings = false;
                this.state.open_reply_mode("forward");
                this.focus_input(TextTarget::ComposeTo);
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &SaveDraft, _, cx| {
                if this.state.save_current_draft() {
                    cx.notify();
                }
            }))
            .on_action(cx.listener(|this, _: &CloseCompose, _, cx| {
                this.state.compose = None;
                this.open_select = None;
                this.context_menu = None;
                this.pending_link = None;
                this.selection = None;
                this.show_shortcuts = false;
                this.show_snooze = false;
                this.show_labels = false;
                this.confirm_delete_forever = false;
                this.go_chord_active = false;
                this.active_input = TextTarget::None;
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &SendCompose, _, cx| {
                this.trigger_send_with_undo(cx);
            }))
            .on_action(cx.listener(|this, _: &FocusSearch, _, cx| {
                this.in_settings = false;
                this.focus_input(TextTarget::Search);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ClearSearch, _, cx| {
                this.state.set_search_query(String::new());
                this.active_input = TextTarget::None;
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &SyncNow, _, cx| {
                this.trigger_sync(cx);
            }))
            .on_action(cx.listener(|this, _: &ToggleSidebar, _, cx| {
                this.sidebar_collapsed = !this.sidebar_collapsed;
                this.persist_ui_prefs();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleDarkMode, _, cx| {
                this.dark_mode = !this.dark_mode;
                this.persist_ui_prefs();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleSettings, _, cx| {
                this.in_settings = !this.in_settings;
                this.active_input = TextTarget::None;
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &UndoAction, _, cx| {
                if this.state.undo_pending_send() {
                    this.focus_input(TextTarget::ComposeBody);
                    cx.notify();
                } else {
                    let ran = this.state.undo_last();
                    this.run_and_sync(ran, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &ToggleShortcuts, _, cx| {
                this.show_shortcuts = !this.show_shortcuts;
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ExpandAll, _, cx| {
                this.state.toggle_expand_all();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleSnooze, _, cx| {
                this.show_snooze = !this.show_snooze;
                this.show_labels = false;
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleLabels, _, cx| {
                this.show_labels = !this.show_labels;
                this.show_snooze = false;
                if this.show_labels {
                    this.focus_input(TextTarget::NewLabel);
                } else {
                    this.active_input = TextTarget::None;
                }
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &PasteText, _, cx| {
                this.paste_from_clipboard(cx);
            }))
            .on_action(cx.listener(|this, _: &CopyText, _, cx| {
                this.copy_active_or_subject(cx);
            }))
            .on_action(cx.listener(|this, _: &CutText, _, cx| {
                this.cut_active_text(cx);
            }))
            .on_action(cx.listener(|this, _: &SelectAllText, _, cx| {
                this.select_all_active(cx);
            }))
            .on_action(cx.listener(|this, _: &StartGoChord, _, cx| {
                this.go_chord_active = true;
                this.state.status = "Go to: i Inbox · s Starred · t Sent · d Drafts · q Quarantine · a Archive · , Settings".into();
                cx.notify();
            }))
            .flex()
            .size_full()
            .bg(p.bg)
            .text_color(p.text)
            .child(self.render_sidebar(p, cx))
            .child(if self.in_settings {
                self.render_settings_view(p, cx).into_any_element()
            } else {
                div()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .flex()
                    .child(self.render_list_pane(p, cx))
                    .child(self.render_reader_pane(p, cx))
                    .into_any_element()
            })
            .children(toast)
            .children(select_overlay)
            .children(context_overlay)
            .children(link_overlay)
            .when(self.show_shortcuts, |el| {
                el.child(self.render_shortcuts_modal(p, cx))
            })
    }
}
