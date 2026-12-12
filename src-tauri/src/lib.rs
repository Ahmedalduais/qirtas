mod agent_runtime;
mod agents;
mod checkpoints;
mod edit_tool;
mod files;
mod mcp;
mod memory;
mod plan;
mod provider_probe;
mod secrets;
mod sessions;
mod shell_tool;
mod skills;
mod system_prompt;
mod terminal;

use std::path::{Path, PathBuf};

use tauri::Manager;
use terminal::TerminalState;

use agent_runtime::AgentRuntime;

// The app was renamed from `com.tc.my-agent` to `app.qirtas.desktop` before its
// first public release. Tauri keys the data folder by identifier, so an existing
// install would otherwise look empty after the rename.
const LEGACY_IDENTIFIER: &str = "com.tc.my-agent";
const CURRENT_IDENTIFIER: &str = "app.qirtas.desktop";

/// Copies the pre-rename data folder once, without overwriting anything newer.
fn migrate_legacy_data(app: &tauri::AppHandle) {
    let Ok(current) = app.path().app_data_dir() else {
        return;
    };
    let marker = current.join("legacy-migrated");
    if marker.exists() {
        return;
    }
    if let Ok(base) = app.path().data_dir() {
        let legacy = base.join(LEGACY_IDENTIFIER);
        if legacy != current && legacy.is_dir() {
            let _ = copy_tree(&legacy, &current);
        }
    }
    let _ = std::fs::create_dir_all(&current);
    let _ = std::fs::write(marker, "1");
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() && !target.exists() {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// WebView2 keeps localStorage — providers, workspaces, every preference — in
/// `%LOCALAPPDATA%\<identifier>\EBWebView`, which is not part of the roaming
/// folder [`migrate_legacy_data`] copies.
fn migrate_webview_profile(local: &Path) {
    let source = local.join(LEGACY_IDENTIFIER);
    let current = local.join(CURRENT_IDENTIFIER);
    let marker = current.join("legacy-webview-migrated");
    if marker.exists() || source == current || !source.is_dir() {
        return;
    }

    let storage = Path::new("EBWebView").join("Default").join("Local Storage");
    let from = source.join(&storage);
    let to = current.join(&storage);
    // The new identifier may have been launched once already, which leaves a
    // blank LevelDB behind. Only replace a profile that holds no settings.
    if !storage_has_settings(&to) && storage_has_settings(&from) {
        let _ = std::fs::remove_dir_all(&to);
        let _ = copy_tree(&from, &to);
    }

    let _ = std::fs::create_dir_all(&current);
    let _ = std::fs::write(marker, "1");
}

/// Local Storage is a LevelDB; its keys live in the log and table files as plain
/// text, so the settings prefix is enough to tell a used profile from a blank one.
fn storage_has_settings(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        entry
            .file_type()
            .map(|kind| kind.is_file())
            .unwrap_or(false)
            && std::fs::read(entry.path())
                .map(|bytes| bytes.windows(7).any(|window| window == b"cersei-"))
                .unwrap_or(false)
    })
}

#[cfg(target_os = "windows")]
fn migrate_legacy_webview_profile() {
    if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        migrate_webview_profile(&local);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Runs before the window exists so the WebView2 profile is not locked yet.
    #[cfg(target_os = "windows")]
    migrate_legacy_webview_profile();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(TerminalState::default())
        .manage(AgentRuntime::default())
        .setup(|app| {
            migrate_legacy_data(app.handle());
            // Transcripts live next to the app's own data so a restart can
            // resume the conversations that the restored tabs point at.
            if let Ok(dir) = app.path().app_data_dir()
                && let Some(state) = app.try_state::<AgentRuntime>()
            {
                state.set_store_dir(dir.join("sessions"));
                state.set_checkpoints_dir(dir.join("checkpoints"));
            }
            // The bundled cersei docs are skills, not prompt text.
            skills::seed_builtin_skills(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            terminal::terminal_prune,
            terminal::shell_list,
            secrets::secret_set,
            secrets::secret_get,
            secrets::secret_delete,
            secrets::secrets_available,
            skills::skills_list,
            agents::agents_list,
            agents::agents_save,
            agents::agents_delete,
            mcp::mcp_probe,
            mcp::mcp_servers_list,
            mcp::mcp_servers_save,
            mcp::mcp_servers_delete,
            mcp::app_info,
            provider_probe::provider_models,
            files::fs_list,
            files::fs_read,
            files::fs_write,
            files::git_branch,
            files::git_status,
            files::git_diff,
            checkpoints::checkpoints_list,
            checkpoints::checkpoints_read,
            checkpoints::checkpoints_restore,
            checkpoints::checkpoints_remove,
            plan::agent_set_plan_mode,
            sessions::sessions_list,
            sessions::sessions_read,
            sessions::sessions_rename,
            sessions::sessions_delete,
            sessions::sessions_export,
            agent_runtime::agent_start,
            agent_runtime::agent_cancel,
            agent_runtime::agent_inject,
            agent_runtime::agent_rewind,
            agent_runtime::agent_respond_permission,
            agent_runtime::agent_respond_question,
            agent_runtime::agent_status,
            agent_runtime::agent_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<TerminalState>() {
                state.close_all();
            }
            if let Some(state) = handle.try_state::<AgentRuntime>() {
                state.close_all();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{CURRENT_IDENTIFIER, LEGACY_IDENTIFIER, copy_tree, migrate_webview_profile};

    #[test]
    fn copies_nested_folders_without_overwriting() {
        let root = std::env::temp_dir().join(format!("qirtas-copy-{}", std::process::id()));
        let from = root.join("old");
        let to = root.join("new");
        let _ = std::fs::remove_dir_all(&root);

        std::fs::create_dir_all(from.join("sessions")).unwrap();
        std::fs::write(from.join("sessions").join("a.jsonl"), "one").unwrap();
        std::fs::write(from.join("agents.json"), "old").unwrap();
        std::fs::create_dir_all(&to).unwrap();
        std::fs::write(to.join("agents.json"), "new").unwrap();

        copy_tree(&from, &to).unwrap();

        assert_eq!(
            std::fs::read_to_string(to.join("sessions").join("a.jsonl")).unwrap(),
            "one"
        );
        // An existing file wins, so a newer install is never rolled back.
        assert_eq!(
            std::fs::read_to_string(to.join("agents.json")).unwrap(),
            "new"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn copies_webview_local_storage_but_never_overwrites_it() {
        let root = std::env::temp_dir().join(format!("qirtas-webview-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);

        let old = root
            .join(LEGACY_IDENTIFIER)
            .join("EBWebView")
            .join("Default")
            .join("Local Storage");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("000001.log"), "cersei-providers").unwrap();

        // A first launch under the new identifier only left a blank profile.
        let new = root
            .join(CURRENT_IDENTIFIER)
            .join("EBWebView")
            .join("Default")
            .join("Local Storage");
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(new.join("000001.log"), "empty").unwrap();

        migrate_webview_profile(&root);

        assert_eq!(
            std::fs::read_to_string(new.join("000001.log")).unwrap(),
            "cersei-providers"
        );

        // A profile that already has settings is newer: leave it alone.
        std::fs::write(new.join("000001.log"), "cersei-providers-newer").unwrap();
        std::fs::remove_file(
            root.join(CURRENT_IDENTIFIER)
                .join("legacy-webview-migrated"),
        )
        .unwrap();
        migrate_webview_profile(&root);
        assert_eq!(
            std::fs::read_to_string(new.join("000001.log")).unwrap(),
            "cersei-providers-newer"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
