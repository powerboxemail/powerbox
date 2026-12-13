use gpui::{
    actions, div, hsla, prelude::*, px, rgba, ClipboardItem, Context, FocusHandle, Focusable,
    FontWeight, KeyBinding, KeyDownEvent, Rgba, SharedString, Window,
};
use powerbox_core::auth::now_ms;
use powerbox_core::models::{ConversationSummary, Message, PresenceState};
use tokio::sync::mpsc::UnboundedReceiver;

use crate::icons::{icon, logo_mark};
use crate::runtime::{BackendCommand, BackendEvent, BackendHandle};
use crate::state::{open_local_path, AssignFilter, DesktopState, FolderTab, UiPrefs};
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
        ToggleStar,
        ToggleUnread,
        ToggleMute,
        AssignMe,
        UnassignThread,
        OpenCompose,
        OpenReply,
        ReplyAll,
        ForwardThread,
        CloseCompose,
        SendCompose,
        FocusSearch,
        ClearSearch,
        SyncNow,
        ToggleSidebar,
        ToggleDarkMode,
        UndoAction,
        ToggleShortcuts,
        ExpandAll,
        ToggleSnooze,
        ToggleLabels,
        PasteText,
        CopyText,
    ]
);

pub fn bind_default_keys(cx: &mut gpui::App) {
    cx.bind_keys([
        KeyBinding::new("j", NextThread, Some("MailView")),
        KeyBinding::new("down", NextThread, Some("MailView")),
        KeyBinding::new("k", PrevThread, Some("MailView")),
        KeyBinding::new("up", PrevThread, Some("MailView")),
        KeyBinding::new("e", ArchiveThread, Some("MailView")),
        KeyBinding::new("backspace", TrashThread, Some("MailView")),
        KeyBinding::new("s", ToggleStar, Some("MailView")),
        KeyBinding::new("u", ToggleUnread, Some("MailView")),
        KeyBinding::new("m", ToggleMute, Some("MailView")),
        KeyBinding::new("a", AssignMe, Some("MailView")),
        KeyBinding::new("shift-a", UnassignThread, Some("MailView")),
        KeyBinding::new("c", OpenCompose, Some("MailView")),
        KeyBinding::new("r", OpenReply, Some("MailView")),
        KeyBinding::new("shift-r", ReplyAll, Some("MailView")),
        KeyBinding::new("f", ForwardThread, Some("MailView")),
        KeyBinding::new("z", UndoAction, Some("MailView")),
        KeyBinding::new("h", ToggleSnooze, Some("MailView")),
        KeyBinding::new("l", ToggleLabels, Some("MailView")),
        KeyBinding::new("[", ToggleSidebar, Some("MailView")),
        KeyBinding::new("cmd-shift-d", ToggleDarkMode, None),
        KeyBinding::new("shift-/", ToggleShortcuts, Some("MailView")),
        KeyBinding::new("escape", CloseCompose, None),
        KeyBinding::new("cmd-enter", SendCompose, None),
        KeyBinding::new("cmd-v", PasteText, None),
        KeyBinding::new("cmd-c", CopyText, None),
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
    ComposeSubject,
    ComposeBody,
    NewLabel,
}

const SEARCH_OPERATORS: &[(&str, &str)] = &[
    ("from:", "Sender"),
    ("assigned:me", "Mine"),
    ("is:unread", "Unread"),
    ("has:attachment", "Attachments"),
    ("in:all", "All mail"),
];

pub struct PowerboxApp {
    pub state: DesktopState,
    focus_handle: FocusHandle,
    active_input: TextTarget,
    theme: ThemeId,
    dark_mode: bool,
    sidebar_collapsed: bool,
    show_theme_picker: bool,
    show_shortcuts: bool,
    show_connect: bool,
    show_snooze: bool,
    show_labels: bool,
    new_label: String,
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
                            app.show_connect = false;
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
            theme: ThemeId::from_key(&prefs.theme_key),
            dark_mode: prefs.dark_mode,
            sidebar_collapsed: prefs.sidebar_collapsed,
            show_theme_picker: false,
            show_shortcuts: false,
            show_connect: false,
            show_snooze: false,
            show_labels: false,
            new_label: String::new(),
            connect_url,
            backend,
        }
    }

    fn persist_ui_prefs(&self) {
        self.state.save_ui_prefs(&UiPrefs {
            theme_key: self.theme.key().into(),
            dark_mode: self.dark_mode,
            sidebar_collapsed: self.sidebar_collapsed,
        });
    }

    fn active_text_mut(&mut self) -> Option<&mut String> {
        match self.active_input {
            TextTarget::Search => Some(&mut self.state.search_query),
            TextTarget::ConnectUrl => Some(&mut self.connect_url),
            TextTarget::NewLabel => Some(&mut self.new_label),
            TextTarget::ComposeTo => self.state.compose.as_mut().map(|c| &mut c.to),
            TextTarget::ComposeSubject => self.state.compose.as_mut().map(|c| &mut c.subject),
            TextTarget::ComposeBody => self.state.compose.as_mut().map(|c| &mut c.body),
            TextTarget::None => None,
        }
    }

    fn paste_from_clipboard(&mut self, cx: &mut Context<Self>) {
        let Some(text) = cx
            .read_from_clipboard()
            .and_then(|item| item.text())
        else {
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
        if self.active_input == TextTarget::Search {
            let mut q = self.state.search_query.clone();
            q.push_str(&cleaned);
            self.state.set_search_query(q);
        } else if let Some(buf) = self.active_text_mut() {
            buf.push_str(&cleaned);
        }
        cx.notify();
    }

    fn copy_active_or_subject(&mut self, cx: &mut Context<Self>) {
        let text = match self.active_input {
            TextTarget::Search => Some(self.state.search_query.clone()),
            TextTarget::ConnectUrl => Some(self.connect_url.clone()),
            TextTarget::NewLabel => Some(self.new_label.clone()),
            TextTarget::ComposeTo => self.state.compose.as_ref().map(|c| c.to.clone()),
            TextTarget::ComposeSubject => self.state.compose.as_ref().map(|c| c.subject.clone()),
            TextTarget::ComposeBody => self.state.compose.as_ref().map(|c| c.body.clone()),
            TextTarget::None => self
                .state
                .selected_conversation()
                .map(|c| c.subject.clone()),
        };
        if let Some(t) = text
            && !t.is_empty()
        {
            cx.write_to_clipboard(ClipboardItem::new_string(t));
            self.state.status = "Copied to clipboard".into();
            cx.notify();
        }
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
        if ran && self.state.connected_server.is_some() {
            self.backend.send(BackendCommand::SyncNow);
        }
        self.emit_presence();
        cx.notify();
    }

    fn handle_key_down(
        &mut self,
        event: &KeyDownEvent,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.active_input == TextTarget::None {
            return;
        }
        if event.keystroke.key == "escape" {
            self.active_input = TextTarget::None;
            self.show_connect = false;
            self.show_shortcuts = false;
            self.show_theme_picker = false;
            self.show_snooze = false;
            self.show_labels = false;
            cx.notify();
            return;
        }
        if event.keystroke.key == "enter" && self.active_input == TextTarget::NewLabel {
            let label = std::mem::take(&mut self.new_label);
            let ran = self.state.add_label_selected(&label);
            if ran {
                self.run_and_sync(true, cx);
            } else {
                cx.notify();
            }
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
        if event.keystroke.key == "enter" && self.active_input == TextTarget::Search {
            self.active_input = TextTarget::None;
            cx.notify();
            return;
        }
        if event.keystroke.key == "tab" {
            self.active_input = match self.active_input {
                TextTarget::ComposeTo => TextTarget::ComposeSubject,
                TextTarget::ComposeSubject => TextTarget::ComposeBody,
                other => other,
            };
            cx.notify();
            return;
        }
        if event.keystroke.key == "backspace" {
            let clear_all = event.keystroke.modifiers.platform;
            match self.active_input {
                TextTarget::Search => {
                    let mut q = self.state.search_query.clone();
                    if clear_all {
                        q.clear();
                    } else {
                        q.pop();
                    }
                    self.state.set_search_query(q);
                }
                TextTarget::ConnectUrl => {
                    if clear_all {
                        self.connect_url.clear();
                    } else {
                        self.connect_url.pop();
                    }
                }
                TextTarget::NewLabel => {
                    if clear_all {
                        self.new_label.clear();
                    } else {
                        self.new_label.pop();
                    }
                }
                TextTarget::ComposeTo => {
                    if let Some(c) = &mut self.state.compose {
                        if clear_all {
                            c.to.clear();
                        } else {
                            c.to.pop();
                        }
                    }
                }
                TextTarget::ComposeSubject => {
                    if let Some(c) = &mut self.state.compose {
                        if clear_all {
                            c.subject.clear();
                        } else {
                            c.subject.pop();
                        }
                    }
                }
                TextTarget::ComposeBody => {
                    if let Some(c) = &mut self.state.compose {
                        if clear_all {
                            c.body.clear();
                        } else {
                            c.body.pop();
                        }
                    }
                }
                TextTarget::None => {}
            }
            cx.notify();
            return;
        }
        if event.keystroke.key == "enter" && self.active_input == TextTarget::ComposeBody {
            if let Some(c) = &mut self.state.compose {
                c.body.push('\n');
            }
            cx.notify();
            return;
        }
        if !event.keystroke.modifiers.platform
            && !event.keystroke.modifiers.control
            && let Some(ch) = event.keystroke.key_char.as_deref()
        {
            match self.active_input {
                TextTarget::Search => {
                    let mut q = self.state.search_query.clone();
                    q.push_str(ch);
                    self.state.set_search_query(q);
                }
                TextTarget::ConnectUrl => {
                    self.connect_url.push_str(ch);
                }
                TextTarget::NewLabel => {
                    self.new_label.push_str(ch);
                }
                TextTarget::ComposeTo => {
                    if let Some(c) = &mut self.state.compose {
                        c.to.push_str(ch);
                    }
                }
                TextTarget::ComposeSubject => {
                    if let Some(c) = &mut self.state.compose {
                        c.subject.push_str(ch);
                    }
                }
                TextTarget::ComposeBody => {
                    if let Some(c) = &mut self.state.compose {
                        c.body.push_str(ch);
                    }
                }
                TextTarget::None => {}
            }
            cx.notify();
        }
    }

    fn render_sidebar(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let collapsed = self.sidebar_collapsed;
        let active_folder = self.state.folder;
        let active_scope = self.state.scope.clone();
        let query_ms = format!("{:.2}ms", self.state.last_query_us as f64 / 1000.0);
        let connected_host = self
            .state
            .connected_server
            .as_deref()
            .and_then(|u| url::Url::parse(u).ok())
            .and_then(|u| u.host_str().map(ToString::to_string));

        let width = if collapsed { 66.0 } else { 256.0 };

        div()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .w(px(width))
            .h_full()
            .bg(p.side)
            .border_r_1()
            .border_color(p.border)
            .px(px(if collapsed { 10.0 } else { 14.0 }))
            .py(px(14.0))
            .gap(px(12.0))
            // Brand header
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .h(px(34.0))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(9.0))
                            .child(logo_mark(24.0, p.logo))
                            .when(!collapsed, |el| {
                                el.child(
                                    div()
                                        .text_size(px(17.0))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(p.text)
                                        .child("powerbox"),
                                )
                            }),
                    )
                    .child(
                        div()
                            .id("toggle-sidebar-btn")
                            .flex()
                            .items_center()
                            .justify_center()
                            .size(px(28.0))
                            .rounded(px(8.0))
                            .cursor_pointer()
                            .hover(move |s| s.bg(p.hover))
                            .child(icon("icons/panel-left.svg", 15.0, p.text_2))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.sidebar_collapsed = !this.sidebar_collapsed;
                                this.persist_ui_prefs();
                                cx.notify();
                            })),
                    ),
            )
            // Primary Compose CTA matching Web's rounded-14 accent button
            .child(
                div()
                    .id("compose-btn")
                    .flex()
                    .items_center()
                    .justify_center()
                    .gap(px(8.0))
                    .h(px(42.0))
                    .w_full()
                    .rounded(px(14.0))
                    .bg(p.accent)
                    .hover(move |s| s.bg(p.accent_hover))
                    .text_color(p.on_accent)
                    .text_size(px(13.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .cursor_pointer()
                    .child(icon("icons/pencil.svg", 15.0, p.on_accent))
                    .when(!collapsed, |el| el.child("Compose"))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.state.open_compose();
                        this.active_input = TextTarget::ComposeTo;
                        cx.notify();
                    })),
            )
            // Primary Folder Nav
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(2.0))
                    .children(FolderTab::ALL.into_iter().map(|tab| {
                        let selected = tab == active_folder;
                        let badge = self.state.folder_badge(tab);
                        let icon_color = if selected { p.accent_text } else { p.text_2 };
                        div()
                            .id(SharedString::from(format!("folder-{}", tab.key())))
                            .flex()
                            .items_center()
                            .justify_between()
                            .h(px(34.0))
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
                                                .text_color(if selected {
                                                    p.accent_text
                                                } else {
                                                    p.text_2
                                                })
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
                                this.active_input = TextTarget::None;
                                this.state.set_folder(tab);
                                this.emit_presence();
                                cx.notify();
                            }))
                    })),
            )
            // Multi-domain & address Inboxes section
            .when(!collapsed, |el| {
                let all_selected = active_scope.is_none();
                let total_unread = self.state.unread_for_scope(None);
                el.child(
                    div()
                        .id("sidebar-inboxes-scroll")
                        .flex_1()
                        .min_h_0()
                        .overflow_y_scroll()
                        .flex()
                        .flex_col()
                        .gap(px(3.0))
                        .pt(px(10.0))
                        .border_t_1()
                        .border_color(p.border)
                        .child(
                            div()
                                .px(px(10.0))
                                .pb(px(4.0))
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
                                .h(px(31.0))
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
                                    this.state.set_scope(None);
                                    this.emit_presence();
                                    cx.notify();
                                })),
                        )
                        .children(self.state.domains.iter().map(|d| {
                            let scope_val = format!("@{}", d.name);
                            let is_selected = active_scope.as_deref() == Some(scope_val.as_str());
                            let domain_unread = self.state.unread_for_scope(Some(&scope_val));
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
                                        .id(SharedString::from(format!("domain-{}", d.name)))
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .h(px(30.0))
                                        .px(px(10.0))
                                        .rounded(px(9.0))
                                        .cursor_pointer()
                                        .bg(if is_selected { p.soft } else { p.side })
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
                                                        .font_weight(if is_selected {
                                                            FontWeight::SEMIBOLD
                                                        } else {
                                                            FontWeight::MEDIUM
                                                        })
                                                        .text_color(if is_selected {
                                                            p.accent_text
                                                        } else {
                                                            p.text
                                                        })
                                                        .truncate()
                                                        .child(d.name.clone()),
                                                ),
                                        )
                                        .when(domain_unread > 0, |row| {
                                            row.child(
                                                div()
                                                    .text_size(px(11.0))
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(if is_selected {
                                                        p.accent_text
                                                    } else {
                                                        p.text_3
                                                    })
                                                    .child(domain_unread.to_string()),
                                            )
                                        })
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.state.set_scope(Some(scope_val.clone()));
                                            this.emit_presence();
                                            cx.notify();
                                        })),
                                )
                                .when(show_children, |group| {
                                    group.children(domain_addrs.into_iter().map(|addr| {
                                        let addr_val = addr.address.clone();
                                        let addr_selected =
                                            active_scope.as_deref() == Some(addr_val.as_str());
                                        let addr_unread =
                                            self.state.unread_for_scope(Some(&addr_val));
                                        let local = addr_val
                                            .split('@')
                                            .next()
                                            .unwrap_or(&addr_val)
                                            .to_string();
                                        div()
                                            .id(SharedString::from(format!("addr-{addr_val}")))
                                            .flex()
                                            .items_center()
                                            .justify_between()
                                            .h(px(26.0))
                                            .pl(px(26.0))
                                            .pr(px(10.0))
                                            .rounded(px(8.0))
                                            .cursor_pointer()
                                            .bg(if addr_selected { p.soft } else { p.side })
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
                                                    .font_weight(if addr_selected {
                                                        FontWeight::SEMIBOLD
                                                    } else {
                                                        FontWeight::NORMAL
                                                    })
                                                    .text_color(if addr_selected {
                                                        p.accent_text
                                                    } else {
                                                        p.text_3
                                                    })
                                                    .truncate()
                                                    .child(format!("{local}@")),
                                            )
                                            .when(addr_unread > 0, |row| {
                                                row.child(
                                                    div()
                                                        .text_size(px(11.0))
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(p.accent_text)
                                                        .child(addr_unread.to_string()),
                                                )
                                            })
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.state.set_scope(Some(addr_val.clone()));
                                                this.emit_presence();
                                                cx.notify();
                                            }))
                                    }))
                                })
                        })),
                )
            })
            // Footer: Theme Picker + Account + Security/Connection + Perf telemetry
            .child(
                div()
                    .when(collapsed, |el| el.mt_auto())
                    .pt(px(10.0))
                    .border_t_1()
                    .border_color(p.border)
                    .flex()
                    .flex_col()
                    .gap(px(8.0))
                    .when(!collapsed && self.show_theme_picker, |el| {
                        el.child(
                            div()
                                .p(px(8.0))
                                .rounded(px(12.0))
                                .bg(p.surface)
                                .border_1()
                                .border_color(p.border)
                                .flex()
                                .flex_col()
                                .gap(px(6.0))
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .child(
                                            div()
                                                .text_size(px(11.0))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(p.text_2)
                                                .child(format!("Theme · {}", self.theme.label())),
                                        )
                                        .child(
                                            div()
                                                .text_size(px(10.5))
                                                .text_color(p.text_3)
                                                .child(if self.dark_mode { "Dark" } else { "Light" }),
                                        ),
                                )
                                .child(div().flex().items_center().justify_between().children(
                                    ThemeId::ALL.into_iter().map(|t| {
                                        let active = self.theme == t;
                                        div()
                                            .id(SharedString::from(format!(
                                                "swatch-{}",
                                                t.label()
                                            )))
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .size(px(24.0))
                                            .rounded_full()
                                            .cursor_pointer()
                                            .border_2()
                                            .border_color(if active {
                                                p.text
                                            } else {
                                                p.surface
                                            })
                                            .child(
                                                div()
                                                    .size(px(16.0))
                                                    .rounded_full()
                                                    .bg(t.swatch()),
                                            )
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.theme = t;
                                                this.persist_ui_prefs();
                                                cx.notify();
                                            }))
                                    }),
                                )),
                        )
                    })
                    .child(if collapsed {
                        div()
                            .flex()
                            .flex_col()
                            .items_center()
                            .gap(px(6.0))
                            .child(
                                div()
                                    .id("dark-toggle-collapsed")
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .size(px(32.0))
                                    .rounded(px(9.0))
                                    .cursor_pointer()
                                    .hover(move |s| s.bg(p.hover))
                                    .child(icon(
                                        if self.dark_mode {
                                            "icons/sun.svg"
                                        } else {
                                            "icons/moon.svg"
                                        },
                                        15.0,
                                        p.text_2,
                                    ))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.dark_mode = !this.dark_mode;
                                        this.persist_ui_prefs();
                                        cx.notify();
                                    })),
                            )
                            .child(avatar_circle(&self.state.actor_email, 30.0, p.dark))
                            .into_any_element()
                    } else {
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap(px(6.0))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(8.0))
                                    .min_w_0()
                                    .child(avatar_circle(&self.state.actor_email, 28.0, p.dark))
                                    .child(
                                        div()
                                            .text_size(px(12.5))
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(p.text)
                                            .truncate()
                                            .child(sanitize_display_text(&self.state.actor_email)),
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
                                            .id("theme-picker-btn")
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .size(px(26.0))
                                            .rounded(px(7.0))
                                            .cursor_pointer()
                                            .hover(move |s| s.bg(p.hover))
                                            .child(
                                                div()
                                                    .size(px(12.0))
                                                    .rounded_full()
                                                    .bg(self.theme.swatch())
                                                    .border_1()
                                                    .border_color(p.border_strong),
                                            )
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.show_theme_picker = !this.show_theme_picker;
                                                cx.notify();
                                            })),
                                    )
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
                                            .child(icon("icons/keyboard.svg", 14.0, p.text_2))
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.show_shortcuts = !this.show_shortcuts;
                                                cx.notify();
                                            })),
                                    ),
                            )
                            .into_any_element()
                    })
                    .when(!collapsed, |el| {
                        el.child(if let Some(host) = connected_host {
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .px(px(8.0))
                                .py(px(6.0))
                                .rounded(px(10.0))
                                .bg(p.surface)
                                .border_1()
                                .border_color(p.border)
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap(px(6.0))
                                        .min_w_0()
                                        .child(
                                            div()
                                                .size(px(7.0))
                                                .rounded_full()
                                                .bg(p.success)
                                                .flex_shrink_0(),
                                        )
                                        .child(
                                            div()
                                                .text_size(px(11.5))
                                                .font_weight(FontWeight::MEDIUM)
                                                .text_color(p.text_2)
                                                .truncate()
                                                .child(host),
                                        ),
                                )
                                .child(
                                    div()
                                        .id("sign-out-btn")
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .size(px(24.0))
                                        .rounded(px(6.0))
                                        .cursor_pointer()
                                        .hover(move |s| s.bg(p.hover))
                                        .child(icon("icons/log-out.svg", 13.0, p.text_3))
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.backend.send(BackendCommand::Disconnect);
                                            cx.notify();
                                        })),
                                )
                                .into_any_element()
                        } else {
                            div()
                                .id("connect-server-btn")
                                .flex()
                                .items_center()
                                .justify_center()
                                .gap(px(7.0))
                                .h(px(32.0))
                                .px(px(10.0))
                                .rounded(px(10.0))
                                .border_1()
                                .border_color(p.border)
                                .bg(p.surface)
                                .hover(move |s| s.bg(p.hover))
                                .text_size(px(12.0))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(p.text)
                                .cursor_pointer()
                                .child(icon("icons/shield.svg", 13.0, p.accent_text))
                                .child("Connect to Powerbox…")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.show_connect = !this.show_connect;
                                    this.active_input = if this.show_connect {
                                        TextTarget::ConnectUrl
                                    } else {
                                        TextTarget::None
                                    };
                                    cx.notify();
                                }))
                                .into_any_element()
                        })
                        .child(
                            div()
                                .px(px(4.0))
                                .text_size(px(10.5))
                                .text_color(p.text_3)
                                .child(format!(
                                    "SQLite FTS5 {query_ms} · {} outbox",
                                    self.state.outbox_pending
                                )),
                        )
                    }),
            )
    }

    fn render_list_pane(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let now = now_ms();
        let search_focused = self.active_input == TextTarget::Search;
        let has_query = !self.state.search_query.is_empty();
        let multi_address = self.state.addresses.len() > 1;
        let folder_unread = self.state.folder_badge(self.state.folder);
        let scope_label = self
            .state
            .scope
            .as_deref()
            .map(|s| s.trim_start_matches('@').to_string());

        div()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .w(px(384.0))
            .h_full()
            .bg(p.surface)
            .border_r_1()
            .border_color(p.border)
            // Sticky Header: Folder Title + Unread Pill + Pill Search + Segmented Filter
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(10.0))
                    .px(px(14.0))
                    .pt(px(16.0))
                    .pb(px(12.0))
                    .border_b_1()
                    .border_color(p.border)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(8.0))
                                    .min_w_0()
                                    .child(
                                        div()
                                            .text_size(px(20.0))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(p.text)
                                            .child(self.state.folder.label()),
                                    )
                                    .when(folder_unread > 0, |el| {
                                        el.child(
                                            div()
                                                .px(px(8.0))
                                                .py(px(2.0))
                                                .rounded_full()
                                                .bg(p.soft)
                                                .text_size(px(11.5))
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(p.accent_text)
                                                .child(format!("{folder_unread} new")),
                                        )
                                    })
                                    .when_some(scope_label, |el, scope| {
                                        el.child(
                                            div()
                                                .px(px(7.0))
                                                .py(px(2.0))
                                                .rounded_full()
                                                .bg(p.surface_2)
                                                .text_size(px(11.0))
                                                .text_color(p.text_2)
                                                .truncate()
                                                .child(scope),
                                        )
                                    }),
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
                    // Pill search input matching Web's .search
                    .child(
                        div()
                            .id("search-box")
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .h(px(36.0))
                            .px(px(12.0))
                            .rounded_full()
                            .border_1()
                            .border_color(if search_focused { p.accent } else { p.border })
                            .bg(if search_focused { p.surface } else { p.surface_2 })
                            .cursor_text()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.active_input = TextTarget::Search;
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
                                    .text_color(if has_query { p.text } else { p.text_3 })
                                    .truncate()
                                    .child(if has_query {
                                        if search_focused {
                                            format!("{}|", self.state.search_query)
                                        } else {
                                            self.state.search_query.clone()
                                        }
                                    } else if search_focused {
                                        "Search mail, from:, assigned:me…".into()
                                    } else {
                                        "Search mail".into()
                                    }),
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
                    // Search operator chips when focused
                    .when(search_focused && !has_query, |el| {
                        el.child(
                            div().flex().flex_wrap().gap(px(5.0)).children(
                                SEARCH_OPERATORS.iter().map(|&(op, _label)| {
                                    div()
                                        .id(SharedString::from(format!("op-{op}")))
                                        .px(px(8.0))
                                        .py(px(3.0))
                                        .rounded_full()
                                        .bg(p.soft)
                                        .hover(move |s| s.bg(p.soft_strong))
                                        .text_size(px(11.0))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(p.accent_text)
                                        .cursor_pointer()
                                        .child(op)
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.state.set_search_query(op.to_string());
                                            cx.notify();
                                        }))
                                }),
                            ),
                        )
                    })
                    // Segmented assignment filter
                    .child(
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
                            ),
                    ),
            )
            // Scrollable Conversation List (or Drafts list)
            .child(if self.state.folder == FolderTab::Drafts {
                self.render_drafts_list(p, now, cx).into_any_element()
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
        _cx: &mut Context<Self>,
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
                                    .text_color(p.danger)
                                    .child("Draft"),
                            )
                            .child(
                                div()
                                    .text_size(px(11.5))
                                    .text_color(p.text_3)
                                    .child(format_short_time(d.updated_at, now)),
                            ),
                    )
                    .child(
                        div()
                            .text_size(px(13.0))
                            .font_weight(FontWeight::MEDIUM)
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
        let sender_raw = conv
            .sender_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&conv.sender);
        let sender = sanitize_display_text(sender_raw);
        let subject = sanitize_display_text(&conv.subject);
        let snippet = sanitize_display_text(&conv.snippet);
        let time_label = format_short_time(conv.created_at, now);
        let has_meta = multi_address || conv.assignee.is_some() || !conv.labels.is_empty();

        div()
            .id(SharedString::from(format!("row-{}", conv.thread_id)))
            .flex()
            .items_start()
            .gap(px(11.0))
            .px(px(11.0))
            .py(px(10.0))
            .rounded(px(12.0))
            .cursor_pointer()
            .bg(if selected { p.soft } else { p.surface })
            .hover(move |s| {
                if selected {
                    s.bg(p.soft)
                } else {
                    s.bg(p.hover)
                }
            })
            .on_click(cx.listener(move |this, _, _, cx| {
                this.active_input = TextTarget::None;
                this.state.select_index(index);
                this.emit_presence();
                cx.notify();
            }))
            // Deterministic-hue circular SenderAvatar
            .child(
                div()
                    .pt(px(2.0))
                    .child(avatar_circle(&sender, 36.0, p.dark)),
            )
            // Content column
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(2.5))
                    // Row 1: Sender + Count + Timestamp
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
                                    .gap(px(6.0))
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
                    // Row 2: Subject + Unread dot + Star + Attachment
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
                                    .when(conv.starred, |el| {
                                        el.child(icon("icons/star-filled.svg", 12.5, p.star))
                                    })
                                    .when(conv.unread, |el| {
                                        el.child(div().size(px(8.0)).rounded_full().bg(p.accent))
                                    }),
                            ),
                    )
                    // Row 3: Snippet
                    .child(
                        div()
                            .text_size(px(12.0))
                            .text_color(p.text_3)
                            .truncate()
                            .child(snippet),
                    )
                    // Row 4: Via address + Assignee + Labels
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
                                            .bg(if selected {
                                                p.surface
                                            } else {
                                                p.surface_2
                                            })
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
                                        .bg(if selected {
                                            p.surface
                                        } else {
                                            p.surface_2
                                        })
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
        let assigned_to_me = conv
            .as_ref()
            .and_then(|c| c.assignee.as_deref())
            .map(|a| a.eq_ignore_ascii_case(&self.state.actor_email))
            .unwrap_or(false);

        div()
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .flex_col()
            .bg(p.bg)
            // Sticky Reader Toolbar
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .h(px(52.0))
                    .px(px(20.0))
                    .border_b_1()
                    .border_color(p.border)
                    .bg(p.surface)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(4.0))
                            .child(icon_toolbar_btn(
                                "act-archive",
                                "icons/archive.svg",
                                Some("Archive"),
                                false,
                                p,
                                cx.listener(|this, _, _, cx| {
                                    let ran = this.state.run_selected_action("archive", None);
                                    this.run_and_sync(ran, cx);
                                }),
                            ))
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
                                "act-unread",
                                "icons/mail.svg",
                                Some(if is_unread { "Read" } else { "Unread" }),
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
                            .child(
                                div()
                                    .w(px(1.0))
                                    .h(px(18.0))
                                    .mx(px(4.0))
                                    .bg(p.border),
                            )
                            .child(icon_toolbar_btn(
                                "act-assign",
                                if assigned_to_me {
                                    "icons/user-check.svg"
                                } else {
                                    "icons/user-plus.svg"
                                },
                                Some(if assigned_to_me {
                                    "Assigned to me"
                                } else {
                                    "Assign to me"
                                }),
                                assigned_to_me,
                                p,
                                cx.listener(move |this, _, _, cx| {
                                    let ran = if assigned_to_me {
                                        this.state.unassign_selected()
                                    } else {
                                        this.state.assign_to_me()
                                    };
                                    this.run_and_sync(ran, cx);
                                }),
                            )),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(10.0))
                            .child(
                                div()
                                    .text_size(px(11.5))
                                    .text_color(p.text_3)
                                    .child(self.state.status.clone()),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(4.0))
                                    .child(
                                        div()
                                            .text_size(px(11.5))
                                            .text_color(p.text_3)
                                            .mr(px(4.0))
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
                    ),
            )
            // Optional Connect to Powerbox Security Card
            .when(self.show_connect, |el| {
                el.child(self.render_connect_banner(p, cx))
            })
            // Optional Snooze Picker Bar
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
            // Optional Inline Label Editor Bar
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
                                .text_color(if self.new_label.is_empty() {
                                    p.text_3
                                } else {
                                    p.text
                                })
                                .cursor_text()
                                .child(if self.new_label.is_empty() && !label_focused {
                                    "Add label + Enter".into()
                                } else if label_focused {
                                    format!("{}|", self.new_label)
                                } else {
                                    self.new_label.clone()
                                })
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.active_input = TextTarget::NewLabel;
                                    cx.notify();
                                })),
                        ),
                )
            })
            // Main Reader Body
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
                    // Subject Header + Presence Pill + Expand/Collapse All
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
                    // Foldable Message Cards
                    .children(
                        self.state
                            .selected_thread
                            .iter()
                            .map(|m| self.render_message_card(m, now, p, cx)),
                    )
                    // Inline Composer or Reply Action Bar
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
                    .flex_1()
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
                            .child("Press c to compose · / to search · ? for shortcuts"),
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
        let msg_id = m.id.clone();
        let sender_raw = m
            .sender_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&m.sender);
        let sender_name = sanitize_display_text(sender_raw);
        let sender_email = sanitize_display_text(&m.sender);
        let recipient = sanitize_display_text(&m.recipient);
        let body = sanitize_display_text(&m.body);
        let preview = body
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
            .flex()
            .flex_col()
            .rounded(px(16.0))
            .bg(p.surface)
            .border_1()
            .border_color(p.border)
            .shadow_xs()
            // Clickable message header (folds when clicked)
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
                            .gap(px(8.0))
                            .flex_shrink_0()
                            .child(
                                div()
                                    .text_size(px(12.0))
                                    .text_color(p.text_3)
                                    .child(format_relative(m.created_at, now)),
                            )
                            .child(
                                div()
                                    .id(SharedString::from(format!("msg-reply-{}", m.id)))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .size(px(28.0))
                                    .rounded(px(8.0))
                                    .hover(move |s| s.bg(p.hover))
                                    .cursor_pointer()
                                    .child(icon("icons/reply.svg", 14.0, p.text_2))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.state.open_reply_mode("reply");
                                        this.active_input = TextTarget::ComposeBody;
                                        this.emit_presence();
                                        cx.notify();
                                    })),
                            ),
                    ),
            )
            // Message body
            .child(
                div()
                    .px(px(18.0))
                    .py(px(16.0))
                    .flex()
                    .flex_col()
                    .gap(px(12.0))
                    .child(
                        div()
                            .text_size(px(14.0))
                            .line_height(px(22.0))
                            .text_color(p.text)
                            .child(body),
                    )
                    // Attachment chips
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
        draft: &crate::state::ComposeState,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let can_cycle = self.state.addresses.iter().filter(|a| a.active).count() > 1;
        let to_focused = self.active_input == TextTarget::ComposeTo;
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
            // Top bar: From cycler + Discard X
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
                            .child(
                                div()
                                    .id("compose-from-cycle")
                                    .flex()
                                    .items_center()
                                    .gap(px(5.0))
                                    .px(px(9.0))
                                    .py(px(3.5))
                                    .rounded_full()
                                    .bg(p.surface)
                                    .border_1()
                                    .border_color(p.border)
                                    .text_size(px(12.0))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(p.text)
                                    .when(can_cycle, |el| el.cursor_pointer())
                                    .child(sanitize_display_text(&draft.from))
                                    .when(can_cycle, |el| {
                                        el.child(icon("icons/chevrons-up-down.svg", 11.5, p.text_3))
                                    })
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.state.cycle_compose_from();
                                        cx.notify();
                                    })),
                            ),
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
            )
            // To field
            .child(
                div()
                    .id("compose-to")
                    .flex()
                    .items_center()
                    .gap(px(10.0))
                    .px(px(16.0))
                    .py(px(9.0))
                    .border_b_1()
                    .border_color(if to_focused { p.accent } else { p.border })
                    .cursor_text()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.active_input = TextTarget::ComposeTo;
                        cx.notify();
                    }))
                    .child(
                        div()
                            .w(px(56.0))
                            .text_size(px(12.5))
                            .text_color(p.text_3)
                            .child("To"),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_size(px(13.0))
                            .text_color(if draft.to.is_empty() { p.text_3 } else { p.text })
                            .child(if draft.to.is_empty() && !to_focused {
                                "recipient@example.com".into()
                            } else if to_focused {
                                format!("{}|", draft.to)
                            } else {
                                draft.to.clone()
                            }),
                    ),
            )
            // Subject field
            .child(
                div()
                    .id("compose-subject")
                    .flex()
                    .items_center()
                    .gap(px(10.0))
                    .px(px(16.0))
                    .py(px(9.0))
                    .border_b_1()
                    .border_color(if subj_focused { p.accent } else { p.border })
                    .cursor_text()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.active_input = TextTarget::ComposeSubject;
                        cx.notify();
                    }))
                    .child(
                        div()
                            .w(px(56.0))
                            .text_size(px(12.5))
                            .text_color(p.text_3)
                            .child("Subject"),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_size(px(13.0))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(if draft.subject.is_empty() {
                                p.text_3
                            } else {
                                p.text
                            })
                            .child(if draft.subject.is_empty() && !subj_focused {
                                "Subject".into()
                            } else if subj_focused {
                                format!("{}|", draft.subject)
                            } else {
                                draft.subject.clone()
                            }),
                    ),
            )
            // Body field
            .child(
                div()
                    .id("compose-body")
                    .min_h(px(130.0))
                    .px(px(16.0))
                    .py(px(14.0))
                    .text_size(px(14.0))
                    .line_height(px(21.0))
                    .text_color(if draft.body.is_empty() {
                        p.text_3
                    } else {
                        p.text
                    })
                    .cursor_text()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.active_input = TextTarget::ComposeBody;
                        cx.notify();
                    }))
                    .child(if draft.body.is_empty() && !body_focused {
                        "Write your message…".into()
                    } else if body_focused {
                        format!("{}|", draft.body)
                    } else {
                        draft.body.clone()
                    }),
            )
            // Send / Discard footer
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
                                        let sent = this.state.queue_compose_send();
                                        this.active_input = TextTarget::None;
                                        this.run_and_sync(sent, cx);
                                    })),
                            )
                            .child(
                                div()
                                    .text_size(px(11.5))
                                    .text_color(p.text_3)
                                    .child("⌘↵ to send · offline-safe outbox"),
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

    fn render_connect_banner(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let url_focused = self.active_input == TextTarget::ConnectUrl;
        div()
            .mx(px(24.0))
            .mt(px(16.0))
            .p(px(16.0))
            .rounded(px(14.0))
            .border_1()
            .border_color(p.accent)
            .bg(p.surface)
            .flex()
            .flex_col()
            .gap(px(10.0))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.0))
                            .child(icon("icons/shield.svg", 16.0, p.accent_text))
                            .child(
                                div()
                                    .text_size(px(13.5))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(p.text)
                                    .child("Connect to Powerbox Cloud or Self-Hosted"),
                            ),
                    )
                    .child(
                        div()
                            .id("connect-close-btn")
                            .flex()
                            .items_center()
                            .justify_center()
                            .size(px(26.0))
                            .rounded(px(7.0))
                            .cursor_pointer()
                            .hover(move |s| s.bg(p.hover))
                            .child(icon("icons/x.svg", 14.0, p.text_2))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.show_connect = false;
                                this.active_input = TextTarget::None;
                                cx.notify();
                            })),
                    ),
            )
            .child(
                div()
                    .text_size(px(12.0))
                    .text_color(p.text_2)
                    .child("Uses OAuth 2.0 + PKCE (S256) with TLS enforcement (https:// required for remote hosts) and macOS Keychain storage."),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.0))
                    .child(
                        div()
                            .id("connect-url-input")
                            .flex_1()
                            .min_w_0()
                            .h(px(36.0))
                            .px(px(12.0))
                            .flex()
                            .items_center()
                            .rounded(px(10.0))
                            .border_1()
                            .border_color(if url_focused { p.accent } else { p.border })
                            .bg(p.surface_2)
                            .text_size(px(13.0))
                            .text_color(p.text)
                            .cursor_text()
                            .child(if url_focused {
                                format!("{}|", self.connect_url)
                            } else {
                                self.connect_url.clone()
                            })
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.active_input = TextTarget::ConnectUrl;
                                cx.notify();
                            })),
                    )
                    .child(
                        div()
                            .id("connect-launch-btn")
                            .h(px(36.0))
                            .px(px(14.0))
                            .flex()
                            .items_center()
                            .rounded(px(10.0))
                            .bg(p.accent)
                            .hover(move |s| s.bg(p.accent_hover))
                            .text_color(p.on_accent)
                            .text_size(px(12.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .cursor_pointer()
                            .child("Sign in in browser")
                            .on_click(cx.listener(|this, _, _, cx| {
                                let url = this.connect_url.trim().to_string();
                                if !url.is_empty() {
                                    this.backend.send(BackendCommand::ConnectBrowser {
                                        server_url: url,
                                    });
                                    this.active_input = TextTarget::None;
                                    cx.notify();
                                }
                            })),
                    ),
            )
    }

    fn render_toast(&self, p: Palette, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let toast = self.state.toast.as_ref()?;
        let has_undo = toast.undo.is_some();
        let bg = if p.dark { p.surface_2 } else { p.text };
        let fg = if p.dark { p.text } else { p.surface };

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
                ),
        )
    }

    fn render_shortcuts_modal(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        const SHORTCUTS: &[(&str, &str)] = &[
            ("j / k", "Next / previous thread"),
            ("e", "Archive conversation"),
            ("⌫", "Move to Trash"),
            ("s", "Star / unstar"),
            ("u", "Mark read / unread"),
            ("m", "Mute / unmute thread"),
            ("h", "Snooze conversation"),
            ("l", "Edit labels"),
            ("a / ⇧A", "Assign to me / unassign"),
            ("c", "Compose new message"),
            ("r / ⇧R / f", "Reply / Reply all / Forward"),
            ("z", "Undo last action"),
            ("/ or ⌘K", "Focus FTS5 search"),
            ("[", "Collapse / expand sidebar"),
            ("⌘⇧D", "Toggle Light / Dark mode"),
            ("⌘R", "Sync now"),
        ];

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
                    .w(px(460.0))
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
                            .gap(px(6.0))
                            .children(SHORTCUTS.iter().map(|&(keys, desc)| {
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .py(px(3.0))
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
                            })),
                    ),
            )
    }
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
        .gap(px(6.0))
        .h(px(32.0))
        .px(px(if label.is_some() { 10.0 } else { 8.0 }))
        .rounded(px(9.0))
        .cursor_pointer()
        .bg(if active { p.soft } else { p.surface })
        .hover(move |s| s.bg(if active { p.soft_strong } else { p.hover }))
        .child(icon(icon_name, 15.0, icon_color))
        .when_some(label, |el, text| {
            el.child(
                div()
                    .text_size(px(12.5))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(if active { p.accent_text } else { p.text_2 })
                    .child(text),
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
        .gap(px(7.0))
        .h(px(36.0))
        .px(px(14.0))
        .rounded(px(11.0))
        .border_1()
        .border_color(p.border)
        .bg(p.surface)
        .hover(move |s| s.bg(p.hover))
        .text_size(px(13.0))
        .font_weight(FontWeight::MEDIUM)
        .text_color(p.text)
        .cursor_pointer()
        .child(icon(icon_name, 14.0, p.text_2))
        .child(label)
        .on_click(on_click)
}

impl Focusable for PowerboxApp {
    fn focus_handle(&self, _cx: &gpui::App) -> FocusHandle {
        self.focus_handle.clone()
    }
}

impl Render for PowerboxApp {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::resolve(self.theme, self.dark_mode);
        let toast = self.render_toast(p, cx);

        div()
            .relative()
            .key_context(if self.active_input == TextTarget::None {
                "MailView"
            } else {
                "TextInput"
            })
            .track_focus(&self.focus_handle)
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
            .on_action(cx.listener(|this, _: &ArchiveThread, _, cx| {
                let ran = this.state.run_selected_action("archive", None);
                this.run_and_sync(ran, cx);
            }))
            .on_action(cx.listener(|this, _: &TrashThread, _, cx| {
                let ran = this.state.run_selected_action("trash", None);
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
                this.state.open_compose();
                this.active_input = TextTarget::ComposeTo;
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &OpenReply, _, cx| {
                this.state.open_reply_mode("reply");
                this.active_input = TextTarget::ComposeBody;
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ReplyAll, _, cx| {
                this.state.open_reply_mode("replyAll");
                this.active_input = TextTarget::ComposeBody;
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ForwardThread, _, cx| {
                this.state.open_reply_mode("forward");
                this.active_input = TextTarget::ComposeTo;
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &CloseCompose, _, cx| {
                this.state.compose = None;
                this.show_connect = false;
                this.show_shortcuts = false;
                this.show_theme_picker = false;
                this.active_input = TextTarget::None;
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &SendCompose, _, cx| {
                let sent = this.state.queue_compose_send();
                this.active_input = TextTarget::None;
                this.run_and_sync(sent, cx);
            }))
            .on_action(cx.listener(|this, _: &FocusSearch, _, cx| {
                this.active_input = TextTarget::Search;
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
            .on_action(cx.listener(|this, _: &UndoAction, _, cx| {
                let ran = this.state.undo_last();
                this.run_and_sync(ran, cx);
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
                this.active_input = if this.show_labels {
                    TextTarget::NewLabel
                } else {
                    TextTarget::None
                };
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &PasteText, _, cx| {
                this.paste_from_clipboard(cx);
            }))
            .on_action(cx.listener(|this, _: &CopyText, _, cx| {
                this.copy_active_or_subject(cx);
            }))
            .flex()
            .size_full()
            .bg(p.bg)
            .text_color(p.text)
            .child(self.render_sidebar(p, cx))
            .child(self.render_list_pane(p, cx))
            .child(self.render_reader_pane(p, cx))
            .children(toast)
            .when(self.show_shortcuts, |el| {
                el.child(self.render_shortcuts_modal(p, cx))
            })
    }
}
