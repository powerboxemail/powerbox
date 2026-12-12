use gpui::{
    actions, div, prelude::*, px, rgb, Context, FocusHandle, Focusable, KeyBinding, KeyDownEvent,
    SharedString, Window,
};
use powerbox_core::models::PresenceState;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::runtime::{BackendCommand, BackendEvent, BackendHandle};
use crate::state::{AssignFilter, DesktopState, FolderTab};

actions!(
    powerbox,
    [
        NextThread,
        PrevThread,
        ArchiveThread,
        TrashThread,
        ToggleStar,
        ToggleUnread,
        AssignMe,
        UnassignThread,
        OpenCompose,
        OpenReply,
        CloseCompose,
        SendCompose,
        FocusSearch,
        ClearSearch,
        SyncNow,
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
        KeyBinding::new("a", AssignMe, Some("MailView")),
        KeyBinding::new("shift-a", UnassignThread, Some("MailView")),
        KeyBinding::new("c", OpenCompose, Some("MailView")),
        KeyBinding::new("r", OpenReply, Some("MailView")),
        KeyBinding::new("escape", CloseCompose, None),
        KeyBinding::new("cmd-enter", SendCompose, None),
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
}

pub struct PowerboxApp {
    pub state: DesktopState,
    focus_handle: FocusHandle,
    active_input: TextTarget,
    show_connect: bool,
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
        Self {
            state,
            focus_handle: cx.focus_handle(),
            active_input: TextTarget::None,
            show_connect: false,
            connect_url,
            backend,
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
            self.state.status = "Refreshed local mirror".into();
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
        if event.keystroke.key == "backspace" {
            match self.active_input {
                TextTarget::Search => {
                    let mut q = self.state.search_query.clone();
                    q.pop();
                    self.state.set_search_query(q);
                }
                TextTarget::ConnectUrl => {
                    self.connect_url.pop();
                }
                TextTarget::ComposeTo => {
                    if let Some(c) = &mut self.state.compose {
                        c.to.pop();
                    }
                }
                TextTarget::ComposeSubject => {
                    if let Some(c) = &mut self.state.compose {
                        c.subject.pop();
                    }
                }
                TextTarget::ComposeBody => {
                    if let Some(c) = &mut self.state.compose {
                        c.body.pop();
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

    fn render_sidebar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let active_folder = self.state.folder;
        let active_scope = self.state.scope.clone();
        let query_ms = format!("{:.2}ms FTS5", self.state.last_query_us as f64 / 1000.0);
        let connected_host = self
            .state
            .connected_server
            .as_deref()
            .and_then(|u| url::Url::parse(u).ok())
            .and_then(|u| u.host_str().map(ToString::to_string));

        div()
            .flex()
            .flex_col()
            .w(px(225.0))
            .h_full()
            .bg(rgb(0xf6f5f2))
            .border_r_1()
            .border_color(rgb(0xe4e2dc))
            .p_3()
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .text_base()
                            .font_weight(gpui::FontWeight::SEMIBOLD)
                            .text_color(rgb(0x161614))
                            .child("powerbox"),
                    )
                    .child(
                        div()
                            .id("compose-btn")
                            .px_2p5()
                            .py_1()
                            .rounded_md()
                            .bg(rgb(0x161614))
                            .text_color(rgb(0xffffff))
                            .text_xs()
                            .cursor_pointer()
                            .child("Compose")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.state.open_compose();
                                this.active_input = TextTarget::ComposeTo;
                                cx.notify();
                            })),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_0p5()
                    .children(FolderTab::ALL.into_iter().map(|tab| {
                        let selected = tab == active_folder;
                        div()
                            .id(SharedString::from(format!("folder-{}", tab.key())))
                            .px_2p5()
                            .py_1p5()
                            .rounded_md()
                            .cursor_pointer()
                            .text_sm()
                            .bg(if selected {
                                rgb(0xe9e6df)
                            } else {
                                rgb(0xf6f5f2)
                            })
                            .text_color(if selected {
                                rgb(0x161614)
                            } else {
                                rgb(0x52504b)
                            })
                            .child(tab.label())
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.active_input = TextTarget::None;
                                this.state.set_folder(tab);
                                this.emit_presence();
                                cx.notify();
                            }))
                    })),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .pt_2()
                    .border_t_1()
                    .border_color(rgb(0xe4e2dc))
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(0x807d75))
                            .px_2()
                            .child("INBOXES"),
                    )
                    .child({
                        let all_selected = active_scope.is_none();
                        div()
                            .id("scope-all")
                            .px_2p5()
                            .py_1()
                            .rounded_md()
                            .cursor_pointer()
                            .text_sm()
                            .bg(if all_selected {
                                rgb(0xe9e6df)
                            } else {
                                rgb(0xf6f5f2)
                            })
                            .text_color(rgb(0x161614))
                            .child("All inboxes")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.state.set_scope(None);
                                this.emit_presence();
                                cx.notify();
                            }))
                    })
                    .children(self.state.domains.iter().map(|d| {
                        let scope_val = format!("@{}", d.name);
                        let is_selected = active_scope.as_deref() == Some(scope_val.as_str());
                        div()
                            .id(SharedString::from(format!("domain-{}", d.name)))
                            .px_2p5()
                            .py_1()
                            .rounded_md()
                            .cursor_pointer()
                            .text_sm()
                            .bg(if is_selected {
                                rgb(0xe9e6df)
                            } else {
                                rgb(0xf6f5f2)
                            })
                            .text_color(rgb(0x52504b))
                            .child(d.name.clone())
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.state.set_scope(Some(scope_val.clone()));
                                this.emit_presence();
                                cx.notify();
                            }))
                    })),
            )
            .child(
                div()
                    .mt_auto()
                    .pt_2()
                    .border_t_1()
                    .border_color(rgb(0xe4e2dc))
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(0x161614))
                            .child(self.state.actor_email.clone()),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(0x807d75))
                            .child(format!(
                                "{query_ms} · {} queued",
                                self.state.outbox_pending
                            )),
                    )
                    .child(if let Some(host) = connected_host {
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_1()
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(0x1f6f43))
                                    .child(format!("● {host}")),
                            )
                            .child(
                                div()
                                    .id("sign-out-btn")
                                    .px_1p5()
                                    .py_0p5()
                                    .rounded_sm()
                                    .border_1()
                                    .border_color(rgb(0xe4e2dc))
                                    .text_xs()
                                    .text_color(rgb(0x52504b))
                                    .cursor_pointer()
                                    .child("Sign out")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.backend.send(BackendCommand::Disconnect);
                                        cx.notify();
                                    })),
                            )
                            .into_any_element()
                    } else {
                        div()
                            .id("connect-server-btn")
                            .px_2p5()
                            .py_1()
                            .rounded_md()
                            .border_1()
                            .border_color(rgb(0xd6d3cb))
                            .bg(rgb(0xffffff))
                            .text_xs()
                            .text_color(rgb(0x161614))
                            .cursor_pointer()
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
                    }),
            )
    }

    fn render_list_pane(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let search_focused = self.active_input == TextTarget::Search;
        let search_display = if self.state.search_query.is_empty() {
            if search_focused {
                "Type to search FTS5…".to_string()
            } else {
                "Search mail (press /)".to_string()
            }
        } else {
            self.state.search_query.clone()
        };

        div()
            .flex()
            .flex_col()
            .w(px(360.0))
            .h_full()
            .bg(rgb(0xffffff))
            .border_r_1()
            .border_color(rgb(0xe4e2dc))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .p_3()
                    .border_b_1()
                    .border_color(rgb(0xeceae4))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .text_base()
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .text_color(rgb(0x161614))
                                    .child(self.state.folder.label()),
                            )
                            .child(
                                div()
                                    .id("sync-btn")
                                    .px_2()
                                    .py_0p5()
                                    .rounded_md()
                                    .border_1()
                                    .border_color(rgb(0xe4e2dc))
                                    .text_xs()
                                    .text_color(rgb(0x52504b))
                                    .cursor_pointer()
                                    .child("Sync")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.trigger_sync(cx);
                                    })),
                            ),
                    )
                    .child(
                        div()
                            .id("search-box")
                            .px_2p5()
                            .py_1p5()
                            .rounded_md()
                            .border_1()
                            .border_color(if search_focused {
                                rgb(0x161614)
                            } else {
                                rgb(0xe4e2dc)
                            })
                            .bg(rgb(0xfaf9f7))
                            .text_sm()
                            .text_color(if self.state.search_query.is_empty() {
                                rgb(0x8e8b82)
                            } else {
                                rgb(0x161614)
                            })
                            .cursor_text()
                            .child(search_display)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.active_input = TextTarget::Search;
                                cx.notify();
                            })),
                    )
                    .child(
                        div().flex().gap_1().children(
                            [AssignFilter::All, AssignFilter::Mine, AssignFilter::Unassigned]
                                .into_iter()
                                .map(|filter| {
                                    let active = self.state.assign_filter == filter;
                                    div()
                                        .id(SharedString::from(format!(
                                            "filter-{}",
                                            filter.label()
                                        )))
                                        .px_2()
                                        .py_0p5()
                                        .rounded_md()
                                        .text_xs()
                                        .cursor_pointer()
                                        .bg(if active {
                                            rgb(0x161614)
                                        } else {
                                            rgb(0xf3f1ec)
                                        })
                                        .text_color(if active {
                                            rgb(0xffffff)
                                        } else {
                                            rgb(0x52504b)
                                        })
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
            .child(
                div()
                    .id("conversation-list")
                    .flex_1()
                    .overflow_y_scroll()
                    .flex()
                    .flex_col()
                    .children(self.state.conversations.iter().enumerate().map(|(i, conv)| {
                        let selected = i == self.state.selected_index;
                        let sender = conv
                            .sender_name
                            .clone()
                            .unwrap_or_else(|| conv.sender.clone());
                        div()
                            .id(SharedString::from(format!("row-{}", conv.thread_id)))
                            .flex()
                            .flex_col()
                            .gap_1()
                            .px_3()
                            .py_2p5()
                            .border_b_1()
                            .border_color(rgb(0xf0eee8))
                            .cursor_pointer()
                            .bg(if selected {
                                rgb(0xf4f1ea)
                            } else {
                                rgb(0xffffff)
                            })
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.active_input = TextTarget::None;
                                this.state.select_index(i);
                                this.emit_presence();
                                cx.notify();
                            }))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .child(
                                        div()
                                            .text_sm()
                                            .font_weight(if conv.unread {
                                                gpui::FontWeight::SEMIBOLD
                                            } else {
                                                gpui::FontWeight::NORMAL
                                            })
                                            .text_color(rgb(0x161614))
                                            .child(sender),
                                    )
                                    .child(
                                        div()
                                            .text_xs()
                                            .text_color(rgb(0x807d75))
                                            .child(if conv.starred { "★" } else { "" }),
                                    ),
                            )
                            .child(
                                div()
                                    .text_sm()
                                    .text_color(rgb(0x282724))
                                    .child(conv.subject.clone()),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(0x7c7971))
                                    .child(conv.snippet.clone()),
                            )
                            .child(
                                div()
                                    .flex()
                                    .gap_1()
                                    .children(conv.assignee.as_ref().map(|a| {
                                        div()
                                            .px_1p5()
                                            .py_0p5()
                                            .rounded_sm()
                                            .bg(rgb(0xe8eef9))
                                            .text_xs()
                                            .text_color(rgb(0x1f4b99))
                                            .child(format!("@{}", a.split('@').next().unwrap_or(a)))
                                    }))
                                    .children(conv.labels.iter().map(|lbl| {
                                        div()
                                            .px_1p5()
                                            .py_0p5()
                                            .rounded_sm()
                                            .bg(rgb(0xf0eee8))
                                            .text_xs()
                                            .text_color(rgb(0x52504b))
                                            .child(lbl.clone())
                                    })),
                            )
                    })),
            )
    }

    fn render_reader_pane(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let presence = self.state.active_presence();
        let replying = presence
            .iter()
            .any(|p| p.state == PresenceState::Replying);
        let presence_text = if presence.is_empty() {
            None
        } else {
            let first = presence[0]
                .name
                .clone()
                .unwrap_or_else(|| presence[0].email.clone());
            let suffix = if replying {
                "is replying…"
            } else {
                "is viewing"
            };
            Some(format!("{first} {suffix}"))
        };

        let conv = self.state.selected_conversation().cloned();
        let url_focused = self.active_input == TextTarget::ConnectUrl;

        div()
            .flex_1()
            .h_full()
            .flex()
            .flex_col()
            .bg(rgb(0xfbfaf8))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .px_4()
                    .py_2p5()
                    .border_b_1()
                    .border_color(rgb(0xe4e2dc))
                    .bg(rgb(0xffffff))
                    .child(
                        div()
                            .flex()
                            .gap_2()
                            .child(toolbar_btn("Archive (e)", "act-archive", cx.listener(
                                |this, _, _, cx| {
                                    let ran = this.state.run_selected_action("archive", None);
                                    this.run_and_sync(ran, cx);
                                },
                            )))
                            .child(toolbar_btn("Trash", "act-trash", cx.listener(
                                |this, _, _, cx| {
                                    let ran = this.state.run_selected_action("trash", None);
                                    this.run_and_sync(ran, cx);
                                },
                            )))
                            .child(toolbar_btn("Star (s)", "act-star", cx.listener(
                                |this, _, _, cx| {
                                    let ran = this.state.toggle_star();
                                    this.run_and_sync(ran, cx);
                                },
                            )))
                            .child(toolbar_btn("Assign to me (a)", "act-assign", cx.listener(
                                |this, _, _, cx| {
                                    let ran = this.state.assign_to_me();
                                    this.run_and_sync(ran, cx);
                                },
                            )))
                            .child(toolbar_btn("Reply (r)", "act-reply", cx.listener(
                                |this, _, _, cx| {
                                    this.state.open_reply();
                                    this.active_input = TextTarget::ComposeBody;
                                    this.emit_presence();
                                    cx.notify();
                                },
                            ))),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(0x807d75))
                            .child(self.state.status.clone()),
                    ),
            )
            .children(self.show_connect.then(|| {
                div()
                    .mx_5()
                    .mt_4()
                    .p_4()
                    .rounded_lg()
                    .bg(rgb(0xffffff))
                    .border_1()
                    .border_color(rgb(0x161614))
                    .flex()
                    .flex_col()
                    .gap_2p5()
                    .child(
                        div()
                            .text_sm()
                            .font_weight(gpui::FontWeight::SEMIBOLD)
                            .text_color(rgb(0x161614))
                            .child("Connect to Powerbox Cloud or Self-Hosted"),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgb(0x6d6a63))
                            .child("Signs in via OAuth 2.0 PKCE in your browser and stores tokens in macOS Keychain."),
                    )
                    .child(
                        div()
                            .id("connect-url-input")
                            .px_2p5()
                            .py_1p5()
                            .rounded_md()
                            .border_1()
                            .border_color(if url_focused {
                                rgb(0x161614)
                            } else {
                                rgb(0xe4e2dc)
                            })
                            .bg(rgb(0xfaf9f7))
                            .text_sm()
                            .text_color(rgb(0x161614))
                            .cursor_text()
                            .child(if self.connect_url.is_empty() {
                                "https://acme.powerbox.email".to_string()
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
                            .flex()
                            .gap_2()
                            .child(
                                div()
                                    .id("connect-browser-submit")
                                    .px_3()
                                    .py_1()
                                    .rounded_md()
                                    .bg(rgb(0x161614))
                                    .text_color(rgb(0xffffff))
                                    .text_xs()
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
                            )
                            .child(toolbar_btn("Cancel", "connect-cancel", cx.listener(
                                |this, _, _, cx| {
                                    this.show_connect = false;
                                    this.active_input = TextTarget::None;
                                    cx.notify();
                                },
                            ))),
                    )
            }))
            .child(if let Some(conv) = conv {
                div()
                    .id("thread-reader")
                    .flex_1()
                    .overflow_y_scroll()
                    .flex()
                    .flex_col()
                    .p_5()
                    .gap_4()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_3()
                            .child(
                                div()
                                    .text_lg()
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .text_color(rgb(0x161614))
                                    .child(conv.subject.clone()),
                            )
                            .children(presence_text.map(|txt| {
                                div()
                                    .px_2()
                                    .py_0p5()
                                    .rounded_md()
                                    .bg(if replying {
                                        rgb(0xfef3c7)
                                    } else {
                                        rgb(0xe8eef9)
                                    })
                                    .text_xs()
                                    .text_color(if replying {
                                        rgb(0x92400e)
                                    } else {
                                        rgb(0x1f4b99)
                                    })
                                    .child(txt)
                            })),
                    )
                    .children(self.state.selected_thread.iter().map(|m| {
                        let who = m.sender_name.clone().unwrap_or_else(|| m.sender.clone());
                        div()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .p_4()
                            .rounded_lg()
                            .bg(rgb(0xffffff))
                            .border_1()
                            .border_color(rgb(0xe8e6df))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap_2()
                                            .child(
                                                div()
                                                    .text_sm()
                                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                                    .text_color(rgb(0x161614))
                                                    .child(who),
                                            )
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .text_color(rgb(0x807d75))
                                                    .child(format!("→ {}", m.recipient)),
                                            )
                                            .children(m.sent_by.as_ref().map(|by| {
                                                div()
                                                    .text_xs()
                                                    .text_color(rgb(0x6d6a63))
                                                    .child(format!("Sent by {by}"))
                                            })),
                                    ),
                            )
                            .child(
                                div()
                                    .text_sm()
                                    .text_color(rgb(0x282724))
                                    .child(m.body.clone()),
                            )
                            .children((!m.attachments.is_empty()).then(|| {
                                div().flex().gap_1().pt_1().children(m.attachments.iter().map(
                                    |file| {
                                        div()
                                            .px_2()
                                            .py_0p5()
                                            .rounded_md()
                                            .bg(rgb(0xf3f1ec))
                                            .text_xs()
                                            .text_color(rgb(0x52504b))
                                            .child(format!("📎 {file}"))
                                    },
                                ))
                            }))
                    }))
                    .children(self.state.compose.as_ref().map(|draft| {
                        let to_focused = self.active_input == TextTarget::ComposeTo;
                        let subj_focused = self.active_input == TextTarget::ComposeSubject;
                        let body_focused = self.active_input == TextTarget::ComposeBody;
                        div()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .p_4()
                            .rounded_lg()
                            .bg(rgb(0xffffff))
                            .border_1()
                            .border_color(rgb(0x161614))
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(rgb(0x6d6a63))
                                    .child(format!("From: {}", draft.from)),
                            )
                            .child(
                                div()
                                    .id("compose-to")
                                    .px_2()
                                    .py_1()
                                    .rounded_md()
                                    .border_1()
                                    .border_color(if to_focused {
                                        rgb(0x161614)
                                    } else {
                                        rgb(0xe4e2dc)
                                    })
                                    .bg(rgb(0xfaf9f7))
                                    .text_xs()
                                    .text_color(rgb(0x161614))
                                    .cursor_text()
                                    .child(if draft.to.is_empty() {
                                        "To: recipient@example.com".to_string()
                                    } else {
                                        format!("To: {}", draft.to)
                                    })
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.active_input = TextTarget::ComposeTo;
                                        cx.notify();
                                    })),
                            )
                            .child(
                                div()
                                    .id("compose-subject")
                                    .px_2()
                                    .py_1()
                                    .rounded_md()
                                    .border_1()
                                    .border_color(if subj_focused {
                                        rgb(0x161614)
                                    } else {
                                        rgb(0xe4e2dc)
                                    })
                                    .bg(rgb(0xfaf9f7))
                                    .text_xs()
                                    .text_color(rgb(0x161614))
                                    .cursor_text()
                                    .child(if draft.subject.is_empty() {
                                        "Subject".to_string()
                                    } else {
                                        draft.subject.clone()
                                    })
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.active_input = TextTarget::ComposeSubject;
                                        cx.notify();
                                    })),
                            )
                            .child(
                                div()
                                    .id("compose-body")
                                    .min_h(px(90.0))
                                    .p_2()
                                    .rounded_md()
                                    .border_1()
                                    .border_color(if body_focused {
                                        rgb(0x161614)
                                    } else {
                                        rgb(0xe4e2dc)
                                    })
                                    .bg(rgb(0xfaf9f7))
                                    .text_sm()
                                    .text_color(rgb(0x161614))
                                    .cursor_text()
                                    .child(if draft.body.is_empty() {
                                        "Write reply… (Cmd+Enter to send, Esc to close)"
                                            .to_string()
                                    } else {
                                        draft.body.clone()
                                    })
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.active_input = TextTarget::ComposeBody;
                                        cx.notify();
                                    })),
                            )
                            .child(
                                div()
                                    .flex()
                                    .gap_2()
                                    .child(
                                        div()
                                            .id("send-compose-btn")
                                            .px_3()
                                            .py_1()
                                            .rounded_md()
                                            .bg(rgb(0x161614))
                                            .text_color(rgb(0xffffff))
                                            .text_xs()
                                            .cursor_pointer()
                                            .child("Send")
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                let sent = this.state.queue_compose_send();
                                                this.active_input = TextTarget::None;
                                                this.run_and_sync(sent, cx);
                                            })),
                                    )
                                    .child(toolbar_btn("Discard", "discard-compose", cx.listener(
                                        |this, _, _, cx| {
                                            this.state.compose = None;
                                            this.active_input = TextTarget::None;
                                            this.emit_presence();
                                            cx.notify();
                                        },
                                    ))),
                            )
                    }))
                    .into_any_element()
            } else {
                div()
                    .flex_1()
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_sm()
                    .text_color(rgb(0x807d75))
                    .child("Select a conversation to read")
                    .into_any_element()
            })
    }
}

fn toolbar_btn(
    label: &'static str,
    id: &'static str,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .px_2p5()
        .py_1()
        .rounded_md()
        .border_1()
        .border_color(rgb(0xe4e2dc))
        .bg(rgb(0xffffff))
        .text_xs()
        .text_color(rgb(0x282724))
        .cursor_pointer()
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
        div()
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
                this.state.open_reply();
                this.active_input = TextTarget::ComposeBody;
                this.emit_presence();
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &CloseCompose, _, cx| {
                this.state.compose = None;
                this.show_connect = false;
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
            .flex()
            .size_full()
            .bg(rgb(0xfbfaf8))
            .text_color(rgb(0x161614))
            .child(self.render_sidebar(cx))
            .child(self.render_list_pane(cx))
            .child(self.render_reader_pane(cx))
    }
}
