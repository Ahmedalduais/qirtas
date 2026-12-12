//! API keys and other secrets stored in the OS credential store.
//!
//! Windows uses Credential Manager, macOS uses Keychain and Linux uses the
//! Secret Service. The webview never needs to persist plaintext keys.

const SERVICE: &str = "cersei-desktop";

fn entry(account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, account).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn secret_set(account: String, secret: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = entry(&account)?;
        entry
            .set_password(&secret)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn secret_get(account: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = entry(&account)?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn secret_delete(account: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = entry(&account)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// True when the platform credential store initialized successfully.
#[tauri::command]
pub async fn secrets_available() -> bool {
    tauri::async_runtime::spawn_blocking(|| {
        keyring::Entry::store_status().is_ok() && keyring::Entry::new(SERVICE, "probe").is_ok()
    })
    .await
    .unwrap_or(false)
}
