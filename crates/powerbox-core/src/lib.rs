pub mod auth;
pub mod client;
pub mod live;
pub mod models;
pub mod store;
pub mod sync;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum PowerboxError {
    #[error("not authenticated")]
    Unauthenticated,

    #[error("server error ({status}): {message}")]
    Api { status: u16, message: String },

    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("websocket error: {0}")]
    WebSocket(#[from] tokio_tungstenite::tungstenite::Error),

    #[error("url error: {0}")]
    Url(#[from] url::ParseError),

    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("protocol error: {0}")]
    Protocol(String),
}
