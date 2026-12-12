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

use std::path::Path;

use tauri::Manager;
use terminal::TerminalState;

use agent_runtime::AgentRuntime;

// The app was renamed from `com.tc.my-agent` to `app.qirtas.desktop` before its
// first public release. Tauri keys the data folder by identifier, so an existing
// install would otherwise look empty after the rename.
const LEGACY_IDENTIFIER: &str = "com.tc.my-agent";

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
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
    use super::copy_tree;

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
}
