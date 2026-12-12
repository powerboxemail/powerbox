use std::collections::HashMap;
use std::process::Command;
use std::time::Duration;

use powerbox_core::auth::{build_authorize_url, new_uuid_v4, PkcePair};
use powerbox_core::client::{validate_server_url, PowerboxClient};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use crate::credentials::StoredSession;

pub const DESKTOP_CLIENT_ID: &str = "powerbox-macos";

pub struct LoopbackLogin {
    listener: TcpListener,
    server_url: String,
    redirect_uri: String,
    authorize_url: String,
    pkce: PkcePair,
    state: String,
}

impl LoopbackLogin {
    pub async fn start(server_url: &str, device_name: &str) -> Result<Self, String> {
        let parsed = validate_server_url(server_url).map_err(|e| e.to_string())?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Could not bind local callback listener: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .port();
        let redirect_uri = format!("http://127.0.0.1:{port}/callback");
        let pkce = PkcePair::generate();
        let state = new_uuid_v4();
        let authorize_url = build_authorize_url(
            parsed.as_str(),
            DESKTOP_CLIENT_ID,
            device_name,
            &redirect_uri,
            &pkce.challenge,
            &state,
        )
        .map_err(|e| e.to_string())?
        .to_string();

        Ok(Self {
            listener,
            server_url: parsed.as_str().trim_end_matches('/').to_string(),
            redirect_uri,
            authorize_url,
            pkce,
            state,
        })
    }

    pub fn authorize_url(&self) -> &str {
        &self.authorize_url
    }

    pub fn redirect_uri(&self) -> &str {
        &self.redirect_uri
    }

    pub fn state(&self) -> &str {
        &self.state
    }

    /// Waits for the browser redirect on `http://127.0.0.1:<port>/callback`,
    /// verifies CSRF `state`, and exchanges the PKCE authorization code for
    /// Bearer + refresh tokens.
    pub async fn wait_and_exchange(self, timeout: Duration) -> Result<StoredSession, String> {
        let (mut stream, _) = tokio::time::timeout(timeout, self.listener.accept())
            .await
            .map_err(|_| "Timed out waiting for browser authorization.".to_string())?
            .map_err(|e| e.to_string())?;

        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
        let req = String::from_utf8_lossy(&buf[..n]);
        let path = req
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .unwrap_or("/");

        let callback_url = Url::parse(&format!("http://127.0.0.1{path}"))
            .map_err(|e| format!("Invalid callback request: {e}"))?;
        let params: HashMap<String, String> = callback_url
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();

        let code = params.get("code").cloned();
        let state = params.get("state").cloned();

        let valid = code.is_some()
            && state
                .as_deref()
                .map(|s| constant_time_eq(s.as_bytes(), self.state.as_bytes()))
                .unwrap_or(false);
        let (status_line, html) = if valid {
            (
                "HTTP/1.1 200 OK",
                "<!doctype html><html><body style=\"font-family:-apple-system,sans-serif;padding:2rem\"><h2>Signed in to Powerbox Desktop</h2><p>You can close this tab and return to Powerbox.</p></body></html>",
            )
        } else {
            (
                "HTTP/1.1 400 Bad Request",
                "<!doctype html><html><body style=\"font-family:-apple-system,sans-serif;padding:2rem\"><h2>Sign-in failed</h2><p>Invalid or mismatched authorization response.</p></body></html>",
            )
        };
        let response = format!(
            "{status_line}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
            html.len()
        );
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;

        let code = code.ok_or_else(|| "Missing authorization code in callback.".to_string())?;
        if !valid {
            return Err("OAuth state mismatch.".into());
        }

        let client = PowerboxClient::new(&self.server_url, DESKTOP_CLIENT_ID)
            .map_err(|e| e.to_string())?;
        let tokens = client
            .exchange_code(&code, &self.redirect_uri, &self.pkce.verifier)
            .await
            .map_err(|e| format!("Token exchange failed: {e}"))?;

        Ok(StoredSession {
            server_url: self.server_url,
            tokens,
        })
    }
}

pub fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("/usr/bin/open");
        c.arg(url);
        c
    };
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", "start", "", url]);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open browser: {e}"))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    for (i, &rhs) in b.iter().enumerate() {
        let lhs = a.get(i).copied().unwrap_or(0);
        diff |= usize::from(lhs ^ rhs);
    }
    diff == 0
}
