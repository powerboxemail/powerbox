use std::sync::{Arc, RwLock};
use std::time::Duration;

use reqwest::{redirect, Method, Response, StatusCode};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use url::Url;

use crate::models::{
    ActInput, ActResult, DeviceInfo, DraftsPage, MessagesPage, MetaSnapshot, PushPlatform,
    SyncDelta, TokenBundle,
};
use crate::PowerboxError;

pub type TokenCallback = Arc<dyn Fn(&TokenBundle) + Send + Sync>;

pub fn validate_server_url(raw: &str) -> Result<Url, PowerboxError> {
    let mut parsed = Url::parse(raw.trim())?;
    let host = parsed.host_str().unwrap_or("");
    let is_loopback = matches!(host, "127.0.0.1" | "localhost" | "[::1]" | "::1");
    match parsed.scheme() {
        "https" => {}
        "http" if is_loopback => {}
        "http" => {
            return Err(PowerboxError::Protocol(
                "Refusing insecure http:// for remote server; use https://.".into(),
            ));
        }
        other => {
            return Err(PowerboxError::Protocol(format!(
                "Unsupported server URL scheme: {other}"
            )));
        }
    }
    if !parsed.path().ends_with('/') {
        let p = format!("{}/", parsed.path());
        parsed.set_path(&p);
    }
    Ok(parsed)
}

#[derive(Clone)]
pub struct PowerboxClient {
    http: reqwest::Client,
    base_url: Url,
    client_id: String,
    tokens: Arc<RwLock<Option<TokenBundle>>>,
    on_tokens: Option<TokenCallback>,
}

impl PowerboxClient {
    pub fn new(
        base_url: &str,
        client_id: impl Into<String>,
    ) -> Result<Self, PowerboxError> {
        let parsed = validate_server_url(base_url)?;
        // Never follow redirects on Bearer-authenticated API requests.
        let http = reqwest::Client::builder()
            .redirect(redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self {
            http,
            base_url: parsed,
            client_id: client_id.into(),
            tokens: Arc::new(RwLock::new(None)),
            on_tokens: None,
        })
    }

    pub fn with_tokens(self, tokens: TokenBundle) -> Self {
        *self.tokens.write().expect("token lock") = Some(tokens);
        self
    }

    pub fn with_token_callback(mut self, cb: TokenCallback) -> Self {
        self.on_tokens = Some(cb);
        self
    }

    pub fn base_url(&self) -> &Url {
        &self.base_url
    }

    pub fn client_id(&self) -> &str {
        &self.client_id
    }

    pub fn tokens(&self) -> Option<TokenBundle> {
        self.tokens.read().expect("token lock").clone()
    }

    pub fn set_tokens(&self, tokens: Option<TokenBundle>) {
        if let (Some(cb), Some(ref bundle)) = (&self.on_tokens, &tokens) {
            cb(bundle);
        }
        *self.tokens.write().expect("token lock") = tokens;
    }

    fn endpoint(&self, path: &str) -> Result<Url, PowerboxError> {
        let rel = path.trim_start_matches('/');
        Ok(self.base_url.join(rel)?)
    }

    pub async fn exchange_code(
        &self,
        code: &str,
        redirect_uri: &str,
        code_verifier: &str,
    ) -> Result<TokenBundle, PowerboxError> {
        let url = self.endpoint("api/v1/auth/token")?;
        let resp = self
            .http
            .post(url)
            .json(&json!({
                "grantType": "authorization_code",
                "code": code,
                "clientId": self.client_id,
                "redirectUri": redirect_uri,
                "codeVerifier": code_verifier,
            }))
            .send()
            .await?;
        let bundle: TokenBundle = decode_json(resp).await?;
        self.set_tokens(Some(bundle.clone()));
        Ok(bundle)
    }

    pub async fn refresh_tokens(&self) -> Result<TokenBundle, PowerboxError> {
        let refresh_token = self
            .tokens()
            .map(|t| t.refresh_token)
            .ok_or(PowerboxError::Unauthenticated)?;
        let url = self.endpoint("api/v1/auth/token")?;
        let resp = self
            .http
            .post(url)
            .json(&json!({
                "grantType": "refresh_token",
                "refreshToken": refresh_token,
                "clientId": self.client_id,
            }))
            .send()
            .await?;
        let bundle: TokenBundle = decode_json(resp).await?;
        self.set_tokens(Some(bundle.clone()));
        Ok(bundle)
    }

    pub async fn revoke_token(&self, token: &str) -> Result<bool, PowerboxError> {
        let url = self.endpoint("api/v1/auth/revoke")?;
        let resp = self
            .http
            .post(url)
            .json(&json!({ "token": token }))
            .send()
            .await?;
        let out: Value = decode_json(resp).await?;
        Ok(out.get("revoked").and_then(Value::as_bool).unwrap_or(false))
    }

    pub async fn list_devices(&self) -> Result<Vec<DeviceInfo>, PowerboxError> {
        #[derive(serde::Deserialize)]
        struct DevicesResp {
            items: Vec<DeviceInfo>,
        }
        let resp: DevicesResp = self
            .authed_json(Method::GET, "api/v1/devices", None::<&()>, None)
            .await?;
        Ok(resp.items)
    }

    pub async fn meta(&self) -> Result<MetaSnapshot, PowerboxError> {
        self.authed_json(Method::GET, "api/v1/meta", None::<&()>, None)
            .await
    }

    pub async fn messages(
        &self,
        folder: Option<&str>,
        before: Option<i64>,
        after_id: Option<&str>,
        limit: usize,
    ) -> Result<MessagesPage, PowerboxError> {
        let mut url = self.endpoint("api/v1/messages")?;
        {
            let mut q = url.query_pairs_mut();
            q.append_pair("limit", &limit.clamp(1, 500).to_string());
            if let Some(f) = folder {
                q.append_pair("folder", f);
            }
            if let Some(b) = before {
                q.append_pair("before", &b.to_string());
            }
            if let Some(a) = after_id {
                q.append_pair("afterId", a);
            }
        }
        self.authed_url_json(Method::GET, url, None::<&()>, None)
            .await
    }

    pub async fn drafts(&self) -> Result<DraftsPage, PowerboxError> {
        self.authed_json(Method::GET, "api/v1/drafts", None::<&()>, None)
            .await
    }

    pub async fn sync(&self, cursor: i64, limit: usize) -> Result<SyncDelta, PowerboxError> {
        let mut url = self.endpoint("api/v1/sync")?;
        {
            let mut q = url.query_pairs_mut();
            q.append_pair("cursor", &cursor.max(0).to_string());
            q.append_pair("limit", &limit.clamp(1, 1000).to_string());
        }
        self.authed_url_json(Method::GET, url, None::<&()>, None)
            .await
    }

    pub async fn act(
        &self,
        input: &ActInput,
        idempotency_key: &str,
    ) -> Result<ActResult, PowerboxError> {
        self.authed_json(
            Method::POST,
            "api/v1/actions",
            Some(input),
            Some(idempotency_key),
        )
        .await
    }

    pub async fn draft_op(
        &self,
        payload: &Value,
        idempotency_key: &str,
    ) -> Result<Value, PowerboxError> {
        self.authed_json(
            Method::POST,
            "api/v1/drafts",
            Some(payload),
            Some(idempotency_key),
        )
        .await
    }

    pub async fn send_draft(
        &self,
        draft_id: &str,
        idempotency_key: &str,
    ) -> Result<Value, PowerboxError> {
        self.authed_json(
            Method::POST,
            "api/v1/send",
            Some(&json!({ "id": draft_id })),
            Some(idempotency_key),
        )
        .await
    }

    pub async fn register_push(
        &self,
        platform: PushPlatform,
        endpoint: &str,
        keys: Option<&Value>,
    ) -> Result<String, PowerboxError> {
        let mut body = json!({
            "platform": platform,
            "endpoint": endpoint,
        });
        if let Some(k) = keys {
            body["keys"] = k.clone();
        }
        let resp: Value = self
            .authed_json(Method::POST, "api/v1/push/register", Some(&body), None)
            .await?;
        Ok(resp
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string())
    }

    pub async fn unregister_push(&self, id: &str) -> Result<(), PowerboxError> {
        let path = format!("api/v1/push/{id}");
        let _: Value = self
            .authed_json(Method::DELETE, &path, None::<&()>, None)
            .await?;
        Ok(())
    }

    /// Downloads an attachment by message ID and attachment index using Bearer
    /// authentication with redirects disabled and a 25 MiB safety cap.
    pub async fn download_attachment(
        &self,
        message_id: &str,
        index: usize,
    ) -> Result<(String, Vec<u8>), PowerboxError> {
        let path = format!("api/v1/messages/{message_id}/attachments/{index}");
        let url = self.endpoint(&path)?;
        let resp = self.send_once(Method::GET, url, None::<&()>, None).await?;
        let status = resp.status();
        if !status.is_success() {
            let msg = resp.text().await.unwrap_or_default();
            return Err(PowerboxError::Api {
                status: status.as_u16(),
                message: msg,
            });
        }
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let bytes = resp.bytes().await?;
        if bytes.len() > 25 * 1024 * 1024 {
            return Err(PowerboxError::Protocol(
                "Attachment exceeds 25 MiB desktop cache limit".into(),
            ));
        }
        Ok((content_type, bytes.to_vec()))
    }

    async fn authed_json<B: Serialize + ?Sized, R: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&B>,
        idempotency_key: Option<&str>,
    ) -> Result<R, PowerboxError> {
        let url = self.endpoint(path)?;
        self.authed_url_json(method, url, body, idempotency_key)
            .await
    }

    async fn authed_url_json<B: Serialize + ?Sized, R: DeserializeOwned>(
        &self,
        method: Method,
        url: Url,
        body: Option<&B>,
        idempotency_key: Option<&str>,
    ) -> Result<R, PowerboxError> {
        let resp = self
            .send_once(method.clone(), url.clone(), body, idempotency_key)
            .await?;
        if resp.status() == StatusCode::UNAUTHORIZED {
            let can_refresh = self
                .tokens()
                .map(|t| !t.refresh_token.is_empty())
                .unwrap_or(false);
            if can_refresh {
                self.refresh_tokens().await?;
                let retried = self.send_once(method, url, body, idempotency_key).await?;
                return decode_json(retried).await;
            }
        }
        decode_json(resp).await
    }

    async fn send_once<B: Serialize + ?Sized>(
        &self,
        method: Method,
        url: Url,
        body: Option<&B>,
        idempotency_key: Option<&str>,
    ) -> Result<Response, PowerboxError> {
        let access = self
            .tokens()
            .map(|t| t.access_token)
            .ok_or(PowerboxError::Unauthenticated)?;
        let mut req = self.http.request(method, url).bearer_auth(access);
        if let Some(key) = idempotency_key {
            req = req.header("Idempotency-Key", key);
        }
        if let Some(b) = body {
            req = req.json(b);
        }
        Ok(req.send().await?)
    }
}

async fn decode_json<T: DeserializeOwned>(resp: Response) -> Result<T, PowerboxError> {
    let status = resp.status();
    let text = resp.text().await?;
    if !status.is_success() {
        let message = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v.get("error")
                    .or_else(|| v.get("message"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
            })
            .unwrap_or(text);
        return Err(PowerboxError::Api {
            status: status.as_u16(),
            message,
        });
    }
    Ok(serde_json::from_str(&text)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_server_url_enforces_tls_for_remote_hosts() {
        assert!(validate_server_url("https://app.powerbox.email").is_ok());
        assert!(validate_server_url("http://127.0.0.1:3000").is_ok());
        assert!(validate_server_url("http://localhost:8787").is_ok());
        assert!(validate_server_url("http://[::1]:3000").is_ok());
        assert!(validate_server_url("http://app.powerbox.email").is_err());
        assert!(validate_server_url("javascript:alert(1)").is_err());
        assert!(validate_server_url("file:///etc/passwd").is_err());
    }
}
