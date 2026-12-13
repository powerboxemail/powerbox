use std::env;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use powerbox_core::models::TokenBundle;
use serde::{Deserialize, Serialize};

const KEYCHAIN_SERVICE: &str = "powerbox-desktop";
const KEYCHAIN_ACCOUNT: &str = "default";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredSession {
    pub server_url: String,
    pub tokens: TokenBundle,
}

fn override_file_path() -> Option<PathBuf> {
    env::var("POWERBOX_CREDENTIAL_FILE")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

pub fn load_session_from_file(path: &Path) -> Option<StoredSession> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_session_to_file(path: &Path, session: &StoredSession) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(session).map_err(|e| e.to_string())?;
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(path).map_err(|e| e.to_string())?;
    file.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn clear_session_file(path: &Path) {
    let _ = fs::remove_file(path);
}

#[cfg(target_os = "macos")]
fn load_from_keychain() -> Option<StoredSession> {
    let out = Command::new("/usr/bin/security")
        .args([
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            KEYCHAIN_ACCOUNT,
            "-w",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8(out.stdout).ok()?;
    let trimmed = text.trim();
    if let Ok(session) = serde_json::from_str::<StoredSession>(trimmed) {
        return Some(session);
    }
    // Decode hex-encoded passwords written via `security -i` (`-X`).
    let bytes = decode_hex(trimmed)?;
    let decoded = String::from_utf8(bytes).ok()?;
    serde_json::from_str(&decoded).ok()
}

#[cfg(target_os = "macos")]
fn encode_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[cfg(target_os = "macos")]
fn decode_hex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    for i in (0..s.len()).step_by(2) {
        out.push(u8::from_str_radix(&s[i..i + 2], 16).ok()?);
    }
    Some(out)
}

/// Writes to macOS Keychain through `security -i` on stdin using hex encoding
/// so tokens never appear in process `argv` (`ps aux`).
#[cfg(target_os = "macos")]
fn save_to_keychain(session: &StoredSession) -> Result<(), String> {
    let json = serde_json::to_string(session).map_err(|e| e.to_string())?;
    let hex = encode_hex(json.as_bytes());
    let mut child = Command::new("/usr/bin/security")
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        writeln!(
            stdin,
            "add-generic-password -U -s {KEYCHAIN_SERVICE} -a {KEYCHAIN_ACCOUNT} -X {hex}"
        )
        .map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn delete_from_keychain() {
    let _ = Command::new("/usr/bin/security")
        .args([
            "delete-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            KEYCHAIN_ACCOUNT,
        ])
        .output();
}

fn default_session_file() -> PathBuf {
    let home = env::var("HOME").unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".powerbox").join("session.json")
}

pub fn load_session() -> Option<StoredSession> {
    if let Some(path) = override_file_path() {
        return load_session_from_file(&path);
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(session) = load_from_keychain() {
            return Some(session);
        }
    }
    load_session_from_file(&default_session_file())
}

pub fn save_session(session: &StoredSession) -> Result<(), String> {
    if let Some(path) = override_file_path() {
        return save_session_to_file(&path, session);
    }
    #[cfg(target_os = "macos")]
    {
        if save_to_keychain(session).is_ok() {
            return Ok(());
        }
    }
    save_session_to_file(&default_session_file(), session)
}

pub fn clear_session() {
    if let Some(path) = override_file_path() {
        clear_session_file(&path);
        return;
    }
    #[cfg(target_os = "macos")]
    delete_from_keychain();
    clear_session_file(&default_session_file());
}
