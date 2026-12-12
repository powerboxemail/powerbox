use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};
use url::Url;

use crate::models::{PresenceActor, PresenceState};
use crate::PowerboxError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LiveEvent {
    Mail {
        seq: Option<i64>,
    },
    Change {
        seq: Option<i64>,
        tab: Option<String>,
    },
    Presence {
        thread_id: String,
        actors: Vec<PresenceActor>,
    },
}

pub struct LiveSession {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
}

impl LiveSession {
    pub async fn connect(base_url: &Url, access_token: &str) -> Result<Self, PowerboxError> {
        let mut ws_url = base_url.join("api/v1/live")?;
        let next_scheme = match ws_url.scheme() {
            "https" => Some("wss"),
            "http" => Some("ws"),
            _ => None,
        };
        if let Some(scheme) = next_scheme {
            let _ = ws_url.set_scheme(scheme);
        }

        let mut req = ws_url.as_str().into_client_request()?;
        let auth = HeaderValue::from_str(&format!("Bearer {access_token}"))
            .map_err(|e| PowerboxError::Protocol(e.to_string()))?;
        req.headers_mut().insert("Authorization", auth);

        let (socket, _) = connect_async(req).await?;
        Ok(Self { socket })
    }

    pub async fn send_presence(
        &mut self,
        thread_id: Option<&str>,
        state: PresenceState,
    ) -> Result<(), PowerboxError> {
        let payload = json!({
            "type": "presence",
            "threadId": thread_id,
            "state": state,
        })
        .to_string();
        self.socket.send(WsMessage::Text(payload.into())).await?;
        Ok(())
    }

    pub async fn send_ping(&mut self) -> Result<(), PowerboxError> {
        self.socket.send(WsMessage::Text("ping".into())).await?;
        Ok(())
    }

    pub async fn next_event(&mut self) -> Result<Option<LiveEvent>, PowerboxError> {
        while let Some(frame) = self.socket.next().await {
            match frame? {
                WsMessage::Text(text) => {
                    let raw = text.as_str();
                    if raw == "pong" {
                        continue;
                    }
                    if let Some(ev) = parse_live_notice(raw) {
                        return Ok(Some(ev));
                    }
                }
                WsMessage::Close(_) => return Ok(None),
                WsMessage::Ping(data) => {
                    self.socket.send(WsMessage::Pong(data)).await?;
                }
                _ => {}
            }
        }
        Ok(None)
    }

    pub async fn close(mut self) -> Result<(), PowerboxError> {
        let _ = self.socket.close(None).await;
        Ok(())
    }
}

pub fn parse_live_notice(raw: &str) -> Option<LiveEvent> {
    let val: Value = serde_json::from_str(raw).ok()?;
    let kind = val.get("kind").and_then(Value::as_str)?;
    match kind {
        "mail" => Some(LiveEvent::Mail {
            seq: val.get("seq").and_then(Value::as_i64),
        }),
        "change" => Some(LiveEvent::Change {
            seq: val.get("seq").and_then(Value::as_i64),
            tab: val
                .get("tab")
                .and_then(Value::as_str)
                .map(ToString::to_string),
        }),
        "presence" => {
            let thread_id = val.get("threadId").and_then(Value::as_str)?.to_string();
            let actors: Vec<PresenceActor> =
                serde_json::from_value(val.get("actors")?.clone()).ok()?;
            Some(LiveEvent::Presence { thread_id, actors })
        }
        _ => None,
    }
}
