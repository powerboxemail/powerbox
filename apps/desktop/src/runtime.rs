use std::sync::{Arc, Mutex};
use std::time::Duration;

use powerbox_core::auth::now_ms;
use powerbox_core::client::PowerboxClient;
use powerbox_core::live::{LiveEvent, LiveSession};
use powerbox_core::models::{PresenceActor, PresenceState, TokenBundle};
use powerbox_core::store::{CachedAttachment, MailStore};
use powerbox_core::sync::SyncEngine;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::task::JoinHandle;

use crate::credentials::{clear_session, save_session, StoredSession};
use crate::oauth::{open_in_browser, LoopbackLogin, DESKTOP_CLIENT_ID};
use crate::state::{attachment_cache_dir, open_local_path, sanitize_attachment_filename};

#[derive(Debug, Clone)]
pub enum BackendCommand {
    ConnectBrowser {
        server_url: String,
    },
    ConnectSession(StoredSession),
    Disconnect,
    SyncNow,
    Presence {
        thread_id: Option<String>,
        state: PresenceState,
    },
    OpenAttachment {
        message_id: String,
        index: usize,
        filename: String,
    },
}

#[derive(Debug, Clone)]
pub enum BackendEvent {
    Connected {
        server_url: String,
    },
    Disconnected,
    Synced {
        status: String,
    },
    LivePresence {
        thread_id: String,
        actors: Vec<PresenceActor>,
    },
    Status(String),
}

pub struct BackendHandle {
    pub cmd_tx: UnboundedSender<BackendCommand>,
}

impl BackendHandle {
    pub fn send(&self, cmd: BackendCommand) {
        let _ = self.cmd_tx.send(cmd);
    }
}

pub fn spawn_backend(
    store: Arc<Mutex<MailStore>>,
    initial: Option<StoredSession>,
) -> (BackendHandle, UnboundedReceiver<BackendEvent>) {
    let (cmd_tx, mut cmd_rx) = unbounded_channel::<BackendCommand>();
    let (ui_tx, ui_rx) = unbounded_channel::<BackendEvent>();

    let cmd_tx_internal = cmd_tx.clone();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async move {
            let mut active_engine: Option<Arc<SyncEngine>> = None;
            let mut presence_tx: Option<UnboundedSender<(Option<String>, PresenceState)>> = None;
            let mut ws_task: Option<JoinHandle<()>> = None;

            if let Some(session) = initial {
                let _ = cmd_tx_internal.send(BackendCommand::ConnectSession(session));
            }

            while let Some(cmd) = cmd_rx.recv().await {
                match cmd {
                    BackendCommand::ConnectBrowser { server_url } => {
                        let _ = ui_tx.send(BackendEvent::Status(
                            "Opening browser to authorize Powerbox Desktop…".into(),
                        ));
                        let device_name = hostname();
                        match LoopbackLogin::start(&server_url, &device_name).await {
                            Ok(login) => {
                                let auth_url = login.authorize_url().to_string();
                                if let Err(err) = open_in_browser(&auth_url) {
                                    let _ = ui_tx.send(BackendEvent::Status(format!(
                                        "{err} — open manually: {auth_url}"
                                    )));
                                } else {
                                    let _ = ui_tx.send(BackendEvent::Status(
                                        "Approve Powerbox Desktop in your browser…".into(),
                                    ));
                                }
                                let tx_done = cmd_tx_internal.clone();
                                let ui_done = ui_tx.clone();
                                tokio::spawn(async move {
                                    match login.wait_and_exchange(Duration::from_secs(300)).await {
                                        Ok(session) => {
                                            let _ = save_session(&session);
                                            let _ = tx_done
                                                .send(BackendCommand::ConnectSession(session));
                                        }
                                        Err(err) => {
                                            let _ = ui_done.send(BackendEvent::Status(err));
                                        }
                                    }
                                });
                            }
                            Err(err) => {
                                let _ = ui_tx.send(BackendEvent::Status(err));
                            }
                        }
                    }
                    BackendCommand::ConnectSession(session) => {
                        if let Some(handle) = ws_task.take() {
                            handle.abort();
                        }
                        let server_url = session.server_url.clone();
                        let save_url = server_url.clone();
                        let client = match PowerboxClient::new(&server_url, DESKTOP_CLIENT_ID) {
                            Ok(c) => c.with_tokens(session.tokens.clone()).with_token_callback(
                                Arc::new(move |bundle: &TokenBundle| {
                                    let _ = save_session(&StoredSession {
                                        server_url: save_url.clone(),
                                        tokens: bundle.clone(),
                                    });
                                }),
                            ),
                            Err(err) => {
                                let _ = ui_tx.send(BackendEvent::Status(format!(
                                    "Invalid server URL: {err}"
                                )));
                                continue;
                            }
                        };

                        let engine = Arc::new(SyncEngine::new(store.clone(), client.clone()));
                        active_engine = Some(engine.clone());
                        let _ = ui_tx.send(BackendEvent::Connected {
                            server_url: server_url.clone(),
                        });
                        let _ = ui_tx.send(BackendEvent::Status("Syncing mailbox…".into()));

                        let sync_res = {
                            let cursor = store.lock().expect("store lock").cursor().unwrap_or(0);
                            if cursor == 0 {
                                engine.bootstrap().await.map(|r| {
                                    format!("Synced {} messages", r.messages_synced)
                                })
                            } else {
                                let _ = engine.flush_outbox().await;
                                engine.sync_once().await.map(|r| {
                                    if r.did_reset {
                                        format!("Re-synced {} messages", r.refreshed_messages)
                                    } else {
                                        format!("Up to date (seq {})", r.cursor)
                                    }
                                })
                            }
                        };
                        match sync_res {
                            Ok(msg) => {
                                let _ = ui_tx.send(BackendEvent::Synced { status: msg });
                            }
                            Err(err) => {
                                let _ = ui_tx
                                    .send(BackendEvent::Status(format!("Sync error: {err}")));
                            }
                        }

                        // Spawn resilient live WebSocket loop with bidirectional presence.
                        let (p_tx, mut p_rx) =
                            unbounded_channel::<(Option<String>, PresenceState)>();
                        presence_tx = Some(p_tx);
                        let ws_client = client.clone();
                        let ws_cmd = cmd_tx_internal.clone();
                        let ws_ui = ui_tx.clone();
                        ws_task = Some(tokio::spawn(async move {
                            let mut backoff = Duration::from_secs(1);
                            while let Some(t) = ws_client.tokens() {
                                if let Ok(mut live) =
                                    LiveSession::connect(ws_client.base_url(), &t.access_token)
                                        .await
                                {
                                    backoff = Duration::from_secs(1);
                                    let mut ping_tick =
                                        tokio::time::interval(Duration::from_secs(30));
                                    ping_tick.tick().await;
                                    loop {
                                        tokio::select! {
                                            ev = live.next_event() => {
                                                match ev {
                                                    Ok(Some(LiveEvent::Presence { thread_id, actors })) => {
                                                        let _ = ws_ui.send(BackendEvent::LivePresence { thread_id, actors });
                                                    }
                                                    Ok(Some(LiveEvent::Mail { .. } | LiveEvent::Change { .. })) => {
                                                        let _ = ws_cmd.send(BackendCommand::SyncNow);
                                                    }
                                                    Ok(None) | Err(_) => break,
                                                }
                                            }
                                            pres = p_rx.recv() => {
                                                match pres {
                                                    Some((tid, st)) => {
                                                        if live.send_presence(tid.as_deref(), st).await.is_err() {
                                                            break;
                                                        }
                                                    }
                                                    None => return,
                                                }
                                            }
                                            _ = ping_tick.tick() => {
                                                if live.send_ping().await.is_err() {
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                }
                                tokio::time::sleep(backoff).await;
                                backoff = (backoff * 2).min(Duration::from_secs(60));
                            }
                        }));
                    }
                    BackendCommand::Disconnect => {
                        if let Some(handle) = ws_task.take() {
                            handle.abort();
                        }
                        presence_tx = None;
                        if let Some(eng) = active_engine.take()
                            && let Some(t) = eng.client().tokens()
                        {
                            let _ = eng.client().revoke_token(&t.access_token).await;
                        }
                        clear_session();
                        let _ = store.lock().expect("store lock").clear_synced_data();
                        let _ = ui_tx.send(BackendEvent::Disconnected);
                    }
                    BackendCommand::SyncNow => {
                        if let Some(engine) = &active_engine {
                            let flush = engine.flush_outbox().await;
                            let sync = engine.sync_once().await;
                            let status = match (flush, sync) {
                                (Ok(f), Ok(s)) => {
                                    if f.succeeded > 0 {
                                        format!(
                                            "Sent {} queued · synced (seq {})",
                                            f.succeeded, s.cursor
                                        )
                                    } else if f.failed > 0 {
                                        format!("{} queued (will retry)", f.failed)
                                    } else {
                                        format!("Up to date (seq {})", s.cursor)
                                    }
                                }
                                (_, Err(err)) => format!("Offline / sync retry: {err}"),
                                (Err(err), _) => format!("Outbox retry: {err}"),
                            };
                            let _ = ui_tx.send(BackendEvent::Synced { status });
                        }
                    }
                    BackendCommand::Presence { thread_id, state } => {
                        if let Some(tx) = &presence_tx {
                            let _ = tx.send((thread_id, state));
                        }
                    }
                    BackendCommand::OpenAttachment {
                        message_id,
                        index,
                        filename,
                    } => {
                        let cache_key = format!("{message_id}:{index}");
                        let cached = store
                            .lock()
                            .expect("store lock")
                            .get_cached_attachment(&cache_key)
                            .ok()
                            .flatten()
                            .map(|c| std::path::PathBuf::from(c.local_path))
                            .filter(|p| p.exists());
                        if let Some(path) = cached {
                            match open_local_path(&path) {
                                Ok(()) => {
                                    let _ = ui_tx.send(BackendEvent::Status(format!(
                                        "Opened {filename}"
                                    )));
                                }
                                Err(err) => {
                                    let _ = ui_tx.send(BackendEvent::Status(err));
                                }
                            }
                        } else if let Some(engine) = &active_engine {
                            let _ = ui_tx.send(BackendEvent::Status(format!(
                                "Downloading {filename}…"
                            )));
                            match engine.client().download_attachment(&message_id, index).await {
                                Ok((content_type, bytes)) => {
                                    let dir = attachment_cache_dir();
                                    let safe_name = sanitize_attachment_filename(&filename);
                                    let path = dir.join(format!("{message_id}-{index}-{safe_name}"));
                                    if std::fs::create_dir_all(&dir).is_ok()
                                        && std::fs::write(&path, &bytes).is_ok()
                                    {
                                        let _ = store
                                            .lock()
                                            .expect("store lock")
                                            .put_cached_attachment(
                                            &CachedAttachment {
                                                cache_key,
                                                content_type,
                                                size: bytes.len() as i64,
                                                local_path: path.to_string_lossy().into_owned(),
                                                cached_at: now_ms(),
                                            },
                                        );
                                        let msg = match open_local_path(&path) {
                                            Ok(()) => format!("Opened {safe_name}"),
                                            Err(err) => err,
                                        };
                                        let _ = ui_tx.send(BackendEvent::Status(msg));
                                    }
                                }
                                Err(err) => {
                                    let _ = ui_tx.send(BackendEvent::Status(format!(
                                        "Attachment download failed: {err}"
                                    )));
                                }
                            }
                        }
                    }
                }
            }
        });
    });

    (BackendHandle { cmd_tx }, ui_rx)
}

fn hostname() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("USER").map(|u| format!("{u}'s Mac")))
        .unwrap_or_else(|_| "Powerbox Desktop".into())
}
