use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use powerbox_core::auth::pkce_challenge;
use powerbox_core::models::{
    Actor, AddressInfo, ComposePayload, DomainInfo, Message, MetaSnapshot, OutboxKind,
    PresenceState, SyncDelta, TokenBundle,
};
use powerbox_core::store::MailStore;
use powerbox_desktop::credentials::{clear_session_file, load_session_from_file, save_session_to_file};
use powerbox_desktop::oauth::LoopbackLogin;
use powerbox_desktop::runtime::{spawn_backend, BackendCommand, BackendEvent};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use url::Url;

#[derive(Default)]
struct ServerState {
    expected_challenge: String,
    draft_ops: Vec<String>,
    sent_drafts: Vec<String>,
}

type Shared = Arc<Mutex<ServerState>>;

async fn token_ep(State(state): State<Shared>, Json(body): Json<Value>) -> impl IntoResponse {
    let verifier = body.get("codeVerifier").and_then(Value::as_str).unwrap_or("");
    let expected = state.lock().unwrap().expected_challenge.clone();
    if pkce_challenge(verifier) != expected {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "bad pkce" })));
    }
    (
        StatusCode::OK,
        Json(json!(TokenBundle {
            token_type: "Bearer".into(),
            access_token: "pbd_desktop_1".into(),
            refresh_token: "pbr_desktop_1".into(),
            expires_in: 2_592_000,
            expires_at: 9_999_999_999_000,
            device_id: "dev-mac".into(),
            scope: "mail".into(),
        })),
    )
}

async fn meta_ep() -> impl IntoResponse {
    Json(json!(MetaSnapshot {
        cursor: 1,
        actor: Actor {
            email: "alex@acme.dev".into(),
            admin: true,
            send: true,
            id: Some("u1".into()),
            name: Some("Alex".into()),
            addresses: None,
        },
        storage_used: 1024,
        domains: vec![DomainInfo {
            name: "acme.dev".into(),
            catch_all: true,
            account: "home".into(),
        }],
        addresses: vec![AddressInfo {
            address: "alex@acme.dev".into(),
            display_name: Some("Alex".into()),
            source: "manual".into(),
            active: true,
            signature: None,
        }],
        muted_threads: vec![],
        blocked_senders: vec![],
    }))
}

async fn messages_ep() -> impl IntoResponse {
    Json(json!({
        "cursor": 1,
        "hasMore": false,
        "items": [Message {
            id: "m1".into(),
            address: "alex@acme.dev".into(),
            folder: "inbox".into(),
            sender: "maya@ex.net".into(),
            sender_name: Some("Maya".into()),
            recipient: "alex@acme.dev".into(),
            subject: "Welcome to Powerbox Desktop".into(),
            body: "Native GPUI sync works end to end.".into(),
            created_at: 1000,
            unread: true,
            starred: false,
            thread_id: "t1".into(),
            reply_id: None,
            reply_to: None,
            internet_id: Some("<m1@ex.net>".into()),
            delivery: "received".into(),
            attachments: vec![],
            raw_bytes: 512,
            sent_by: None,
            prior_folder: None,
            snoozed_until: None,
            woke_at: None,
            labels: vec![],
        }]
    }))
}

async fn drafts_get() -> impl IntoResponse {
    Json(json!({ "cursor": 1, "items": [] }))
}

async fn drafts_post(State(state): State<Shared>, Json(body): Json<Value>) -> impl IntoResponse {
    let op = body.get("op").and_then(Value::as_str).unwrap_or("").to_string();
    state.lock().unwrap().draft_ops.push(op.clone());
    if op == "new" {
        return Json(json!({
            "draft": { "id": "11111111-1111-4111-8111-111111111111", "version": 1 },
            "seq": 2
        }));
    }
    Json(json!({ "version": 2, "updatedAt": 2000, "seq": 3 }))
}

async fn send_post(State(state): State<Shared>, Json(body): Json<Value>) -> impl IntoResponse {
    if let Some(id) = body.get("id").and_then(Value::as_str) {
        state.lock().unwrap().sent_drafts.push(id.to_string());
    }
    Json(json!({ "ok": true, "seq": 4 }))
}

async fn sync_ep() -> impl IntoResponse {
    Json(json!(SyncDelta {
        cursor: 4,
        latest_seq: 4,
        has_more: false,
        reset: false,
        changes: vec![],
    }))
}

async fn live_ep(ws: WebSocketUpgrade) -> impl IntoResponse {
    ws.on_upgrade(drive_live)
}

async fn drive_live(mut socket: WebSocket) {
    while let Some(Ok(msg)) = socket.recv().await {
        if let AxumWsMessage::Text(txt) = msg
            && let Ok(val) = serde_json::from_str::<Value>(txt.as_str())
            && let Some(tid) = val.get("threadId").and_then(Value::as_str)
        {
            let reply = json!({
                "kind": "presence",
                "threadId": tid,
                "actors": [{ "email": "priya@acme.dev", "name": "Priya", "state": "replying" }]
            });
            let _ = socket
                .send(AxumWsMessage::Text(reply.to_string().into()))
                .await;
            break;
        }
    }
}

#[tokio::test]
async fn desktop_loopback_pkce_credentials_backend_send_and_live_presence() {
    let shared = Arc::new(Mutex::new(ServerState::default()));
    let app = Router::new()
        .route("/api/v1/auth/token", post(token_ep))
        .route("/api/v1/meta", get(meta_ep))
        .route("/api/v1/messages", get(messages_ep))
        .route("/api/v1/drafts", get(drafts_get).post(drafts_post))
        .route("/api/v1/send", post(send_post))
        .route("/api/v1/sync", get(sync_ep))
        .route("/api/v1/live", get(live_ep))
        .with_state(shared.clone());

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    // 1. Start loopback PKCE login and capture the challenge from the authorize URL.
    let login = LoopbackLogin::start(&base_url, "Alex's Mac").await.unwrap();
    let auth_url = Url::parse(login.authorize_url()).unwrap();
    assert_eq!(auth_url.path(), "/authorize");
    let challenge = auth_url
        .query_pairs()
        .find(|(k, _)| k == "code_challenge")
        .unwrap()
        .1
        .to_string();
    shared.lock().unwrap().expected_challenge = challenge;

    let callback_uri = Url::parse(login.redirect_uri()).unwrap();
    let port = callback_uri.port().unwrap();
    let state = login.state().to_string();

    // Simulate browser redirecting back to http://127.0.0.1:<port>/callback?code=...&state=...
    let browser_task = tokio::spawn(async move {
        let mut sock = TcpStream::connect(format!("127.0.0.1:{port}"))
            .await
            .unwrap();
        let req = format!(
            "GET /callback?code=pbc_test_code&state={state} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"
        );
        sock.write_all(req.as_bytes()).await.unwrap();
        let mut resp = Vec::new();
        let _ = sock.read_to_end(&mut resp).await;
        String::from_utf8_lossy(&resp).to_string()
    });

    let session = login
        .wait_and_exchange(Duration::from_secs(5))
        .await
        .unwrap();
    let html = browser_task.await.unwrap();
    assert!(html.contains("200 OK"));
    assert_eq!(session.tokens.access_token, "pbd_desktop_1");

    // 2. Credential file persistence round-trip.
    let cred_path = std::env::temp_dir().join(format!(
        "powerbox-desktop-cred-{}.json",
        powerbox_core::auth::new_uuid_v4()
    ));
    save_session_to_file(&cred_path, &session).unwrap();
    assert_eq!(load_session_from_file(&cred_path), Some(session.clone()));
    clear_session_file(&cred_path);

    // 3. Boot reactive backend: auto-bootstrap + ComposeAndSend flush + live WS presence.
    let store = Arc::new(Mutex::new(MailStore::open_in_memory().unwrap()));
    let (handle, mut events) = spawn_backend(store.clone(), Some(session));

    let mut got_connected = false;
    let mut got_synced = false;
    for _ in 0..6 {
        let ev = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .unwrap()
            .unwrap();
        match ev {
            BackendEvent::Connected { .. } => got_connected = true,
            BackendEvent::Synced { .. } => {
                got_synced = true;
                break;
            }
            _ => {}
        }
    }
    assert!(got_connected && got_synced);

    // Enqueue a ComposeAndSend reply and trigger SyncNow.
    {
        let payload = ComposePayload {
            from: "alex@acme.dev".into(),
            to: "maya@ex.net".into(),
            cc: String::new(),
            bcc: String::new(),
            subject: "Re: Welcome to Powerbox Desktop".into(),
            body: "Sent straight from GPUI!".into(),
            parent: Some("m1".into()),
            mode: Some("reply".into()),
        };
        store
            .lock()
            .unwrap()
            .enqueue_outbox(
                OutboxKind::ComposeAndSend,
                serde_json::to_string(&payload).unwrap(),
            )
            .unwrap();
    }
    handle.send(BackendCommand::SyncNow);
    let flush_ev = tokio::time::timeout(Duration::from_secs(5), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(flush_ev, BackendEvent::Synced { .. }));
    assert_eq!(
        shared.lock().unwrap().draft_ops,
        vec!["new".to_string(), "save".to_string()]
    );
    assert_eq!(
        shared.lock().unwrap().sent_drafts,
        vec!["11111111-1111-4111-8111-111111111111".to_string()]
    );

    // Send live presence and verify teammate presence event flows back to UI.
    handle.send(BackendCommand::Presence {
        thread_id: Some("t1".into()),
        state: PresenceState::Viewing,
    });
    let mut got_presence = false;
    for _ in 0..5 {
        let ev = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .unwrap()
            .unwrap();
        if let BackendEvent::LivePresence { thread_id, actors } = ev {
            assert_eq!(thread_id, "t1");
            assert_eq!(actors[0].state, PresenceState::Replying);
            got_presence = true;
            break;
        }
    }
    assert!(got_presence);
}
