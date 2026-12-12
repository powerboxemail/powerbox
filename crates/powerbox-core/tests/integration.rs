use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tokio::net::TcpListener;

use powerbox_core::auth::{pkce_challenge, PkcePair};
use powerbox_core::client::PowerboxClient;
use powerbox_core::live::{LiveEvent, LiveSession};
use powerbox_core::models::{
    ActInput, Actor, AddressInfo, DomainInfo, DraftSummary, Message, MetaSnapshot, PresenceActor,
    PresenceState, PushPlatform, SyncChange, SyncDelta, SyncEntity, SyncOp, TokenBundle,
};
use powerbox_core::store::{ConversationQuery, MailStore};
use powerbox_core::sync::SyncEngine;

#[derive(Default)]
struct MockServerState {
    expected_challenge: String,
    access_token: String,
    refresh_token: String,
    cursor: i64,
    pruned_through: i64,
    messages: Vec<Message>,
    changes: Vec<SyncChange>,
    seen_idempotency: HashSet<String>,
    action_executions: usize,
    presence_received: Vec<Value>,
}

type SharedState = Arc<Mutex<MockServerState>>;

fn sample_message(id: &str, thread: &str, subject: &str, body: &str, at: i64) -> Message {
    Message {
        id: id.into(),
        address: "support@acme.com".into(),
        folder: "inbox".into(),
        sender: "customer@example.net".into(),
        sender_name: Some("Taylor Brooks".into()),
        recipient: "support@acme.com".into(),
        subject: subject.into(),
        body: body.into(),
        created_at: at,
        unread: true,
        starred: false,
        thread_id: thread.into(),
        reply_id: None,
        reply_to: None,
        internet_id: Some(format!("<{id}@example.net>")),
        delivery: "received".into(),
        attachments: vec![],
        raw_bytes: 1024,
        sent_by: None,
        prior_folder: None,
        snoozed_until: None,
        woke_at: None,
        labels: vec![],
    }
}

fn check_bearer(headers: &HeaderMap, state: &MockServerState) -> Result<(), (StatusCode, Json<Value>)> {
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if auth == format!("Bearer {}", state.access_token) {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Device token is invalid or expired." })),
        ))
    }
}

async fn handle_token(
    State(state): State<SharedState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let mut s = state.lock().unwrap();
    match body.get("grantType").and_then(Value::as_str) {
        Some("authorization_code") => {
            let verifier = body.get("codeVerifier").and_then(Value::as_str).unwrap_or("");
            if pkce_challenge(verifier) != s.expected_challenge {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "PKCE verification failed." })),
                );
            }
            s.access_token = "pbd_access_1".into();
            s.refresh_token = "pbr_refresh_1".into();
            (
                StatusCode::OK,
                Json(json!(TokenBundle {
                    token_type: "Bearer".into(),
                    access_token: s.access_token.clone(),
                    refresh_token: s.refresh_token.clone(),
                    expires_in: 2_592_000,
                    expires_at: 9_999_999_999_000,
                    device_id: "dev-1".into(),
                    scope: "mail".into(),
                })),
            )
        }
        Some("refresh_token") => {
            let supplied = body.get("refreshToken").and_then(Value::as_str).unwrap_or("");
            if supplied != s.refresh_token {
                return (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({ "error": "Invalid refresh token." })),
                );
            }
            s.access_token = "pbd_access_2".into();
            s.refresh_token = "pbr_refresh_2".into();
            (
                StatusCode::OK,
                Json(json!(TokenBundle {
                    token_type: "Bearer".into(),
                    access_token: s.access_token.clone(),
                    refresh_token: s.refresh_token.clone(),
                    expires_in: 2_592_000,
                    expires_at: 9_999_999_999_000,
                    device_id: "dev-1".into(),
                    scope: "mail".into(),
                })),
            )
        }
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Unsupported grant" })),
        ),
    }
}

async fn handle_meta(State(state): State<SharedState>, headers: HeaderMap) -> impl IntoResponse {
    let s = state.lock().unwrap();
    if let Err(e) = check_bearer(&headers, &s) {
        return e;
    }
    (
        StatusCode::OK,
        Json(json!(MetaSnapshot {
            cursor: s.cursor,
            actor: Actor {
                email: "alex@acme.com".into(),
                admin: true,
                send: true,
                id: Some("u1".into()),
                name: Some("Alex Chen".into()),
                addresses: None,
            },
            storage_used: 2048,
            domains: vec![DomainInfo {
                name: "acme.com".into(),
                catch_all: true,
                account: "home".into(),
            }],
            addresses: vec![AddressInfo {
                address: "support@acme.com".into(),
                display_name: Some("Acme Support".into()),
                source: "manual".into(),
                active: true,
                signature: None,
            }],
            muted_threads: vec![],
            blocked_senders: vec![],
        })),
    )
}

#[derive(serde::Deserialize)]
struct MsgParams {
    limit: Option<usize>,
    before: Option<i64>,
    #[serde(rename = "afterId")]
    after_id: Option<String>,
}

async fn handle_messages(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Query(q): Query<MsgParams>,
) -> impl IntoResponse {
    let s = state.lock().unwrap();
    if let Err(e) = check_bearer(&headers, &s) {
        return e;
    }
    let mut items = s.messages.clone();
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
    if let Some(before) = q.before {
        let after_id = q.after_id.unwrap_or_default();
        items.retain(|m| m.created_at < before || (m.created_at == before && m.id < after_id));
    }
    let limit = q.limit.unwrap_or(100);
    let has_more = items.len() > limit;
    items.truncate(limit);
    (
        StatusCode::OK,
        Json(json!({
            "cursor": s.cursor,
            "hasMore": has_more,
            "items": items,
        })),
    )
}

async fn handle_drafts(State(state): State<SharedState>, headers: HeaderMap) -> impl IntoResponse {
    let s = state.lock().unwrap();
    if let Err(e) = check_bearer(&headers, &s) {
        return e;
    }
    (
        StatusCode::OK,
        Json(json!({
            "cursor": s.cursor,
            "items": [DraftSummary {
                id: "draft-1".into(),
                from: "support@acme.com".into(),
                to: "customer@example.net".into(),
                subject: "Re: Cloud invoice".into(),
                snippet: "Here is your receipt".into(),
                updated_at: 500,
            }]
        })),
    )
}

#[derive(serde::Deserialize)]
struct SyncParams {
    cursor: i64,
}

async fn handle_sync(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Query(q): Query<SyncParams>,
) -> impl IntoResponse {
    let s = state.lock().unwrap();
    if let Err(e) = check_bearer(&headers, &s) {
        return e;
    }
    if q.cursor < s.pruned_through || q.cursor > s.cursor {
        return (
            StatusCode::OK,
            Json(json!(SyncDelta {
                cursor: s.cursor,
                latest_seq: s.cursor,
                has_more: false,
                reset: true,
                changes: vec![],
            })),
        );
    }
    let changes: Vec<SyncChange> = s
        .changes
        .iter()
        .filter(|c| c.seq > q.cursor)
        .cloned()
        .collect();
    let next_cursor = changes.last().map(|c| c.seq).unwrap_or(q.cursor);
    (
        StatusCode::OK,
        Json(json!(SyncDelta {
            cursor: next_cursor,
            latest_seq: s.cursor,
            has_more: false,
            reset: false,
            changes,
        })),
    )
}

async fn handle_actions(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(_input): Json<ActInput>,
) -> impl IntoResponse {
    let mut s = state.lock().unwrap();
    if let Err(e) = check_bearer(&headers, &s) {
        return e;
    }
    let key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if key.is_empty() || s.seen_idempotency.insert(key) {
        s.action_executions += 1;
        s.cursor += 1;
    }
    (
        StatusCode::OK,
        Json(json!({ "changed": 1, "undo": [], "seq": s.cursor })),
    )
}

async fn handle_push_register(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(_body): Json<Value>,
) -> impl IntoResponse {
    let s = state.lock().unwrap();
    if let Err(e) = check_bearer(&headers, &s) {
        return e;
    }
    (StatusCode::OK, Json(json!({ "id": "push-sub-1" })))
}

async fn handle_live(
    State(state): State<SharedState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    {
        let s = state.lock().unwrap();
        if let Err(e) = check_bearer(&headers, &s) {
            return e.into_response();
        }
    }
    ws.on_upgrade(move |socket| drive_ws(socket, state))
}

async fn drive_ws(mut socket: WebSocket, state: SharedState) {
    let _ = socket
        .send(AxumWsMessage::Text(
            json!({ "kind": "mail", "seq": 42 }).to_string().into(),
        ))
        .await;
    while let Some(Ok(msg)) = socket.recv().await {
        if let AxumWsMessage::Text(text) = msg {
            if text.as_str() == "ping" {
                let _ = socket.send(AxumWsMessage::Text("pong".into())).await;
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(text.as_str()) {
                state.lock().unwrap().presence_received.push(val.clone());
                if let Some(tid) = val.get("threadId").and_then(Value::as_str) {
                    let reply = json!({
                        "kind": "presence",
                        "threadId": tid,
                        "actors": [{ "email": "priya@acme.com", "name": "Priya", "state": "replying" }]
                    });
                    let _ = socket
                        .send(AxumWsMessage::Text(reply.to_string().into()))
                        .await;
                    break;
                }
            }
        }
    }
}

async fn spawn_mock_server(state: SharedState) -> String {
    let app = Router::new()
        .route("/api/v1/auth/token", post(handle_token))
        .route("/api/v1/meta", get(handle_meta))
        .route("/api/v1/messages", get(handle_messages))
        .route("/api/v1/drafts", get(handle_drafts))
        .route("/api/v1/sync", get(handle_sync))
        .route("/api/v1/actions", post(handle_actions))
        .route("/api/v1/push/register", post(handle_push_register))
        .route("/api/v1/live", get(handle_live))
        .with_state(state);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    format!("http://{addr}")
}

#[tokio::test]
async fn end_to_end_pkce_sync_fts5_outbox_and_live_ws() {
    let pkce = PkcePair::generate();
    assert_eq!(pkce.verifier.len(), 43);
    assert_eq!(pkce.challenge, pkce_challenge(&pkce.verifier));

    let state = Arc::new(Mutex::new(MockServerState {
        expected_challenge: pkce.challenge.clone(),
        cursor: 2,
        messages: vec![
            sample_message(
                "m1",
                "t1",
                "Cloud invoice #404",
                "Please find your April hosting invoice attached.",
                1_000,
            ),
            sample_message(
                "m2",
                "t2",
                "DNS migration question",
                "Should we point MX to mx1.powerbox.email?",
                2_000,
            ),
        ],
        ..Default::default()
    }));
    let base_url = spawn_mock_server(state.clone()).await;

    // 1. Exchange PKCE auth code and verify token callback fires on rotation.
    let rotated = Arc::new(Mutex::new(Vec::<String>::new()));
    let rotated_cb = rotated.clone();
    let client = PowerboxClient::new(&base_url, "powerbox-macos")
        .unwrap()
        .with_token_callback(Arc::new(move |bundle| {
            rotated_cb.lock().unwrap().push(bundle.access_token.clone());
        }));

    let tokens = client
        .exchange_code("pbc_code_1", "powerbox://auth", &pkce.verifier)
        .await
        .unwrap();
    assert_eq!(tokens.access_token, "pbd_access_1");

    // 2. Bootstrap local SQLite + FTS5 store.
    let store = Arc::new(Mutex::new(MailStore::open_in_memory().unwrap()));
    let engine = SyncEngine::new(store.clone(), client.clone());
    let boot = engine.bootstrap().await.unwrap();
    assert_eq!(boot.messages_synced, 2);
    assert_eq!(boot.drafts_synced, 1);
    assert_eq!(boot.cursor, 2);

    // 3. Automatic 401 refresh rotation when server invalidates access token.
    state.lock().unwrap().access_token = "pbd_expired_on_server".into();
    let push_id = client
        .register_push(PushPlatform::Apns, "apns-token-abc", None)
        .await
        .unwrap();
    assert_eq!(push_id, "push-sub-1");
    assert_eq!(
        client.tokens().unwrap().access_token,
        "pbd_access_2",
        "401 should automatically rotate refresh token"
    );
    assert_eq!(rotated.lock().unwrap().len(), 2);

    // 4. Local FTS5 search (<5ms) + operators (assigned:, is:unread, -exclude).
    let start = Instant::now();
    let hits = {
        let s = store.lock().unwrap();
        s.list_conversations(&ConversationQuery {
            folder: "inbox".into(),
            query: "invoice -dns".into(),
            ..ConversationQuery::folder("inbox")
        })
        .unwrap()
    };
    assert!(start.elapsed().as_millis() < 100);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].thread_id, "t1");

    // 5. Delta sync applies assignment + label + new message refresh.
    {
        let mut s = state.lock().unwrap();
        s.cursor = 5;
        s.messages[0].labels.push("billing".into());
        s.messages.push(sample_message(
            "m3",
            "t3",
            "Urgent outage alert",
            "Primary cluster recovered cleanly.",
            3_000,
        ));
        s.changes.push(SyncChange {
            seq: 3,
            entity: SyncEntity::Assignment,
            id: "t1".into(),
            op: SyncOp::Upsert,
            payload: Some(json!({ "assignee": "alex@acme.com" })),
            at: 3_000,
        });
        s.changes.push(SyncChange {
            seq: 4,
            entity: SyncEntity::Label,
            id: "m1".into(),
            op: SyncOp::Upsert,
            payload: Some(json!({ "label": "billing" })),
            at: 3_001,
        });
        s.changes.push(SyncChange {
            seq: 5,
            entity: SyncEntity::Message,
            id: "m3".into(),
            op: SyncOp::Upsert,
            payload: None,
            at: 3_002,
        });
    }
    let delta_report = engine.sync_once().await.unwrap();
    assert!(!delta_report.did_reset);
    assert_eq!(delta_report.changes_applied, 3);
    assert_eq!(delta_report.cursor, 5);
    assert_eq!(delta_report.refreshed_messages, 3);

    let mine = store
        .lock()
        .unwrap()
        .list_conversations(&ConversationQuery {
            folder: "inbox".into(),
            query: "assigned:me label:billing".into(),
            ..ConversationQuery::folder("inbox")
        })
        .unwrap();
    assert_eq!(mine.len(), 1);
    assert_eq!(mine[0].thread_id, "t1");
    assert_eq!(mine[0].assignee.as_deref(), Some("alex@acme.com"));
    assert_eq!(mine[0].labels, vec!["billing".to_string()]);

    // 6. Optimistic local archive + durable offline outbox flush with Idempotency-Key.
    let queued = engine
        .queue_action(ActInput {
            action: "archive".into(),
            threads: Some(vec!["t2".into()]),
            ids: None,
            until: None,
            label: None,
            pattern: None,
            existing: None,
            assignee: None,
        })
        .unwrap();
    // Immediately archived locally before network flush.
    let inbox_after_optimistic = store
        .lock()
        .unwrap()
        .list_conversations(&ConversationQuery::folder("inbox"))
        .unwrap();
    assert!(!inbox_after_optimistic.iter().any(|c| c.thread_id == "t2"));
    assert_eq!(store.lock().unwrap().outbox_len().unwrap(), 1);

    // Flush outbox + verify replaying the exact same Idempotency-Key does not double-execute.
    let flushed = engine.flush_outbox().await.unwrap();
    assert_eq!(flushed.succeeded, 1);
    assert_eq!(flushed.failed, 0);
    assert_eq!(store.lock().unwrap().outbox_len().unwrap(), 0);
    let _ = client
        .act(
            &serde_json::from_str::<ActInput>(&queued.payload_json).unwrap(),
            &queued.idempotency_key,
        )
        .await
        .unwrap();
    assert_eq!(state.lock().unwrap().action_executions, 1);

    // 7. Server history prune triggers `reset: true` -> automatic full re-bootstrap.
    {
        let mut s = state.lock().unwrap();
        s.pruned_through = 10;
        s.cursor = 12;
    }
    let reset_report = engine.sync_once().await.unwrap();
    assert!(reset_report.did_reset);
    assert_eq!(reset_report.cursor, 12);

    // 8. Live WebSocket receives `mail` notice with seq, sends `presence`, and receives teammate `presence`.
    let token = client.tokens().unwrap().access_token;
    let mut live = LiveSession::connect(client.base_url(), &token)
        .await
        .unwrap();
    assert_eq!(
        live.next_event().await.unwrap(),
        Some(LiveEvent::Mail { seq: Some(42) })
    );
    live.send_ping().await.unwrap();
    live.send_presence(Some("t1"), PresenceState::Viewing)
        .await
        .unwrap();
    assert_eq!(
        live.next_event().await.unwrap(),
        Some(LiveEvent::Presence {
            thread_id: "t1".into(),
            actors: vec![PresenceActor {
                email: "priya@acme.com".into(),
                name: Some("Priya".into()),
                state: PresenceState::Replying,
            }],
        })
    );
    live.close().await.unwrap();
    assert_eq!(state.lock().unwrap().presence_received.len(), 1);
}

#[test]
fn store_fts5_operators_outbox_retry_and_attachment_cache() {
    use powerbox_core::models::OutboxKind;
    use powerbox_core::store::CachedAttachment;

    let mut store = MailStore::open_in_memory().unwrap();
    let mut m1 = sample_message(
        "m1",
        "t1",
        "Quarterly tax receipt",
        "Attached PDF receipt for Q1 filing.",
        100,
    );
    m1.sender = "billing@stripe.com".into();
    m1.sender_name = Some("Stripe Billing".into());
    m1.attachments = vec!["receipt.pdf".into()];
    m1.starred = true;

    let mut m2 = sample_message(
        "m2",
        "t2",
        "Weekend coffee",
        "Let us grab coffee on Saturday morning.",
        200,
    );
    m2.unread = false;
    m2.folder = "archive".into();

    store.upsert_messages(&[m1, m2]).unwrap();

    // Operator matrix: from:, has:attachment, is:starred, in:all, phrase search.
    let q1 = store
        .list_conversations(&ConversationQuery {
            folder: "inbox".into(),
            query: "from:stripe has:attachment is:starred \"Q1 filing\"".into(),
            ..ConversationQuery::folder("inbox")
        })
        .unwrap();
    assert_eq!(q1.len(), 1);
    assert_eq!(q1[0].thread_id, "t1");
    assert_eq!(q1[0].attachment_count, 1);

    let q_all = store
        .list_conversations(&ConversationQuery {
            folder: "inbox".into(),
            query: "in:all is:read coffee".into(),
            ..ConversationQuery::folder("inbox")
        })
        .unwrap();
    assert_eq!(q_all.len(), 1);
    assert_eq!(q_all[0].thread_id, "t2");

    // Outbox retry backoff keeps the same Idempotency-Key and defers next_attempt_at.
    let item = store
        .enqueue_outbox(OutboxKind::SendDraft, r#"{"id":"d1"}"#.into())
        .unwrap();
    let key = item.idempotency_key.clone();
    store
        .fail_outbox(&item.id, "network timeout", item.created_at + 5_000)
        .unwrap();
    assert!(store.due_outbox(item.created_at + 1_000, 10).unwrap().is_empty());
    let due = store.due_outbox(item.created_at + 6_000, 10).unwrap();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0].idempotency_key, key);
    assert_eq!(due[0].attempts, 1);
    assert_eq!(due[0].last_error.as_deref(), Some("network timeout"));

    // Attachment cache round-trip.
    let cached = CachedAttachment {
        cache_key: "m1:0".into(),
        content_type: "application/pdf".into(),
        size: 42_000,
        local_path: "/tmp/receipt.pdf".into(),
        cached_at: 999,
    };
    store.put_cached_attachment(&cached).unwrap();
    assert_eq!(store.get_cached_attachment("m1:0").unwrap(), Some(cached));
}
