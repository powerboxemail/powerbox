use std::env;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use gpui::{
    actions, point, prelude::*, px, size, App, Bounds, Focusable, KeyBinding, TitlebarOptions,
    WindowBounds, WindowOptions,
};
use gpui_platform::application;
use powerbox_core::models::TokenBundle;
use powerbox_core::store::MailStore;
use powerbox_desktop::app::{bind_default_keys, PowerboxApp};
use powerbox_desktop::credentials::{load_session, StoredSession};
use powerbox_desktop::icons::PowerboxAssets;
use powerbox_desktop::runtime::spawn_backend;
use powerbox_desktop::state::DesktopState;

actions!(powerbox_app, [Quit]);

fn default_db_path() -> PathBuf {
    if let Ok(custom) = env::var("POWERBOX_DB_PATH") {
        return PathBuf::from(custom);
    }
    let home = env::var("HOME").unwrap_or_else(|_| ".".into());
    let dir = PathBuf::from(home).join(".powerbox");
    let _ = std::fs::create_dir_all(&dir);
    dir.join("mail.db")
}

fn initial_session() -> Option<StoredSession> {
    if let (Ok(server_url), Ok(access_token)) =
        (env::var("POWERBOX_URL"), env::var("POWERBOX_ACCESS_TOKEN"))
    {
        return Some(StoredSession {
            server_url,
            tokens: TokenBundle {
                token_type: "Bearer".into(),
                access_token,
                refresh_token: env::var("POWERBOX_REFRESH_TOKEN").unwrap_or_default(),
                expires_in: 2_592_000,
                expires_at: 0,
                device_id: "desktop-env".into(),
                scope: "mail".into(),
            },
        });
    }
    load_session()
}

fn main() {
    let store = Arc::new(Mutex::new(
        MailStore::open(default_db_path()).expect("open local Powerbox SQLite mirror"),
    ));
    let session = initial_session();
    let has_session = session.is_some();
    let (backend, events) = spawn_backend(store.clone(), session);

    application()
        .with_assets(PowerboxAssets)
        .run(move |cx: &mut App| {
            bind_default_keys(cx);
            cx.bind_keys([KeyBinding::new("cmd-q", Quit, None)]);
            cx.on_action(|_: &Quit, cx| cx.quit());
            cx.on_window_closed(|cx, _window_id| {
                if cx.windows().is_empty() {
                    cx.quit();
                }
            })
            .detach();
            let bounds = Bounds::centered(None, size(px(1360.0), px(860.0)), cx);
        let store_for_win = store.clone();
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions {
                    title: None,
                    appears_transparent: true,
                    traffic_light_position: Some(point(px(14.0), px(16.0))),
                }),
                ..Default::default()
            },
            move |window, cx| {
                let view = cx.new(|cx| {
                    let mut state = DesktopState::new(store_for_win, None);
                    if !has_session {
                        state.seed_demo_if_empty();
                    }
                    PowerboxApp::new(state, backend, events, cx)
                });
                let focus = view.read(cx).focus_handle(cx);
                window.focus(&focus, cx);
                view
            },
        )
        .detach_and_log_err(cx);
        cx.activate(true);
    });
}
