use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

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
    fs::write(path, json).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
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
    serde_json::from_str(text.trim()).ok()
}

#[cfg(target_os = "macos")]
fn save_to_keychain(session: &StoredSession) -> Result<(), String> {
    let json = serde_json::to_string(session).map_err(|e| e.to_string())?;
    let out = Command::new("/usr/bin/security")
        .args([
            "add-generic-password",
            "-U",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            KEYCHAIN_ACCOUNT,
            "-w",
            &json,
        ])
        .output()
        .map_err(|e| e.to_string())?;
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
