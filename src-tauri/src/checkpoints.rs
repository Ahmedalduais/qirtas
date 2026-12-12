//! Pre-write snapshots ("checkpoints") for agent file edits.
//!
//! Every mutating file tool (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`,
//! `ApplyPatch`) records the previous bytes of each target *before* the tool
//! runs. The UI can then show what a turn changed and rewind it, which is the
//! one safety net every modern coding agent ships.
//!
//! Layout on disk:
//!
//! ```text
//! <app_data>/checkpoints/<session>/<turn>/manifest.json
//! <app_data>/checkpoints/<session>/<turn>/files/<n>.bin
//! ```
//!
//! The manifest is rewritten after each snapshot, so a crash mid-turn still
//! leaves a usable (partial) checkpoint.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use cersei::prelude::async_trait;
use cersei::tools::{Tool, ToolContext, ToolResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::agent_runtime::AgentRuntime;

/// Above this size a file is recorded as "changed but not restorable".
const MAX_SNAPSHOT_BYTES: u64 = 8 * 1024 * 1024;
/// Oldest turns are pruned once a session keeps more than this many.
const KEEP_TURNS: usize = 40;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointFile {
    /// Absolute path exactly as the tool addressed it.
    pub path: String,
    /// Path relative to the workspace root, always with `/` separators.
    pub relative: String,
    /// False when the tool created the file.
    pub existed: bool,
    /// True when the previous content was binary or too large to keep.
    pub skipped: bool,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointTurn {
    pub turn_id: String,
    pub created_at: u64,
    pub prompt: String,
    pub files: Vec<CheckpointFile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointDiff {
    pub path: String,
    pub existed: bool,
    pub binary: bool,
    pub old_content: String,
    pub new_content: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub restored: usize,
    /// Files whose previous content was never captured (binary or oversized).
    pub skipped: Vec<String>,
}

struct ActiveTurn {
    dir: PathBuf,
    turn: CheckpointTurn,
    seen: HashSet<String>,
    index: usize,
}

struct Recorder(Mutex<ActiveTurn>);

static ACTIVE: LazyLock<Mutex<HashMap<String, Arc<Recorder>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static TURN_SEQ: AtomicU64 = AtomicU64::new(0);

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

fn millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0)
}

fn safe_name(value: &str) -> String {
    value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

fn session_dir(root: &Path, session_id: &str) -> PathBuf {
    root.join(safe_name(session_id))
}

fn is_binary(bytes: &[u8]) -> bool {
    bytes.contains(&0)
}

fn write_manifest(dir: &Path, turn: &CheckpointTurn) -> Result<(), String> {
    let body = serde_json::to_vec_pretty(turn).map_err(|error| error.to_string())?;
    fs::write(dir.join("manifest.json"), body).map_err(|error| error.to_string())
}

fn load_turn(
    root: &Path,
    session_id: &str,
    turn_id: &str,
) -> Result<(PathBuf, CheckpointTurn), String> {
    let dir = session_dir(root, session_id).join(safe_name(turn_id));
    let body = fs::read(dir.join("manifest.json")).map_err(|_| "unknown-checkpoint".to_string())?;
    let turn: CheckpointTurn = serde_json::from_slice(&body).map_err(|error| error.to_string())?;
    Ok((dir, turn))
}

fn same_path(left: &str, right: &str) -> bool {
    if cfg!(windows) {
        left.replace('/', "\\")
            .eq_ignore_ascii_case(&right.replace('/', "\\"))
    } else {
        left == right
    }
}

/* ------------------------------------------------------------------ */
/* Recording                                                           */
/* ------------------------------------------------------------------ */

/// Opens a checkpoint for the turn that is about to run and returns its id.
pub fn begin(root: &Path, session_id: &str, prompt: &str) -> String {
    let turn_id = format!("{}-{}", millis(), TURN_SEQ.fetch_add(1, Ordering::SeqCst));
    let dir = session_dir(root, session_id).join(safe_name(&turn_id));
    let _ = fs::create_dir_all(dir.join("files"));

    let turn = CheckpointTurn {
        turn_id: turn_id.clone(),
        created_at: millis(),
        prompt: prompt.chars().take(500).collect(),
        files: Vec::new(),
    };
    let _ = write_manifest(&dir, &turn);

    if let Ok(mut active) = ACTIVE.lock() {
        active.insert(
            session_id.to_string(),
            Arc::new(Recorder(Mutex::new(ActiveTurn {
                dir,
                turn,
                seen: HashSet::new(),
                index: 0,
            }))),
        );
    }

    prune(root, session_id);
    turn_id
}

/// Closes the active checkpoint. The manifest is already on disk.
pub fn end(session_id: &str) {
    let recorder = ACTIVE
        .lock()
        .ok()
        .and_then(|mut active| active.remove(session_id));
    if let Some(recorder) = recorder
        && let Ok(state) = recorder.0.lock()
        && state.turn.files.is_empty()
    {
        // A read-only turn leaves nothing to review; drop its folder.
        let _ = fs::remove_dir_all(&state.dir);
    }
}

/// Keeps only the newest [`KEEP_TURNS`] folders for one session.
fn prune(root: &Path, session_id: &str) {
    let mut turns = list(root, session_id);
    if turns.len() <= KEEP_TURNS {
        return;
    }
    turns.sort_by_key(|turn| turn.created_at);
    let drop_count = turns.len() - KEEP_TURNS;
    for turn in turns.into_iter().take(drop_count) {
        let _ = fs::remove_dir_all(session_dir(root, session_id).join(safe_name(&turn.turn_id)));
    }
}

/// Records the previous state of one file. No-op when no turn is active.
pub fn snapshot(session_id: &str, workspace: &Path, path: &Path) {
    let recorder = ACTIVE
        .lock()
        .ok()
        .and_then(|active| active.get(session_id).cloned());
    let Some(recorder) = recorder else {
        return;
    };

    let key = crate::agent_runtime::path_key(path);
    let Ok(mut state) = recorder.0.lock() else {
        return;
    };
    if !state.seen.insert(key) {
        return;
    }

    let existed = path.is_file();
    let size = if existed {
        fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
    } else {
        0
    };

    let mut entry = CheckpointFile {
        path: path.to_string_lossy().to_string(),
        relative: relative_to(workspace, path),
        existed,
        skipped: false,
        size,
        backup: None,
    };

    if existed {
        match fs::read(path) {
            Ok(bytes) if bytes.len() as u64 <= MAX_SNAPSHOT_BYTES && !is_binary(&bytes) => {
                let name = format!("{}.bin", state.index);
                state.index += 1;
                if fs::write(state.dir.join("files").join(&name), &bytes).is_ok() {
                    entry.backup = Some(name);
                } else {
                    entry.skipped = true;
                }
            }
            _ => entry.skipped = true,
        }
    }

    state.turn.files.push(entry);
    let _ = write_manifest(&state.dir, &state.turn);
}

fn relative_to(workspace: &Path, path: &Path) -> String {
    let mut base = workspace.components().peekable();
    let mut target = path.components().peekable();

    // Windows compares paths case-insensitively; walk the shared prefix so the
    // returned path keeps the real spelling from the file system.
    loop {
        match (base.peek(), target.peek()) {
            (Some(left), Some(right)) if same_component(left, right) => {
                base.next();
                target.next();
            }
            _ => break,
        }
    }

    if base.peek().is_some() {
        return path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
    }

    target
        .map(|part| part.as_os_str().to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn same_component(left: &std::path::Component<'_>, right: &std::path::Component<'_>) -> bool {
    let left = left.as_os_str().to_string_lossy();
    let right = right.as_os_str().to_string_lossy();
    if cfg!(windows) {
        left.eq_ignore_ascii_case(&right)
    } else {
        left == right
    }
}

/* ------------------------------------------------------------------ */
/* Reading & restoring                                                 */
/* ------------------------------------------------------------------ */

pub fn list(root: &Path, session_id: &str) -> Vec<CheckpointTurn> {
    let dir = session_dir(root, session_id);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };

    let mut turns: Vec<CheckpointTurn> = entries
        .flatten()
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .filter_map(|entry| fs::read(entry.path().join("manifest.json")).ok())
        .filter_map(|body| serde_json::from_slice::<CheckpointTurn>(&body).ok())
        // Read-only turns leave an empty manifest; the panel only lists turns
        // that actually wrote something.
        .filter(|turn| !turn.files.is_empty())
        .collect();

    turns.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    turns
}

pub fn read(
    root: &Path,
    session_id: &str,
    turn_id: &str,
    path: &str,
) -> Result<CheckpointDiff, String> {
    let (dir, turn) = load_turn(root, session_id, turn_id)?;
    let entry = turn
        .files
        .iter()
        .find(|file| same_path(&file.path, path) || file.relative == path)
        .ok_or("unknown-file")?;

    let old = entry
        .backup
        .as_ref()
        .and_then(|name| fs::read(dir.join("files").join(name)).ok())
        .unwrap_or_default();
    let binary = is_binary(&old);
    let new = fs::read(&entry.path).unwrap_or_default();

    Ok(CheckpointDiff {
        path: entry.path.clone(),
        existed: entry.existed,
        binary: binary || is_binary(&new),
        old_content: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&old).to_string()
        },
        new_content: if is_binary(&new) {
            String::new()
        } else {
            String::from_utf8_lossy(&new).to_string()
        },
    })
}

pub fn restore(root: &Path, session_id: &str, turn_id: &str) -> Result<RestoreReport, String> {
    let (dir, turn) = load_turn(root, session_id, turn_id)?;
    let mut report = RestoreReport {
        restored: 0,
        skipped: Vec::new(),
    };

    for entry in &turn.files {
        let target = PathBuf::from(&entry.path);

        if !entry.existed {
            if target.exists() {
                fs::remove_file(&target).map_err(|error| error.to_string())?;
                report.restored += 1;
            }
            continue;
        }

        let Some(backup) = entry.backup.as_ref() else {
            report.skipped.push(entry.relative.clone());
            continue;
        };

        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        fs::copy(dir.join("files").join(backup), &target).map_err(|error| error.to_string())?;
        report.restored += 1;
    }

    let _ = fs::remove_dir_all(&dir);
    Ok(report)
}

pub fn remove(root: &Path, session_id: &str, turn_id: &str) -> Result<(), String> {
    let dir = session_dir(root, session_id).join(safe_name(turn_id));
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/* ------------------------------------------------------------------ */
/* Tool wrapper                                                        */
/* ------------------------------------------------------------------ */

/// Wraps the mutating tools so each one snapshots its targets first.
pub fn wrap(tools: Vec<Box<dyn Tool>>, session_id: &str, workspace: &Path) -> Vec<Box<dyn Tool>> {
    tools
        .into_iter()
        .map(|tool| {
            let name = tool.name().to_string();
            match name.as_str() {
                "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => Box::new(CheckpointGuard {
                    inner: tool,
                    session_id: session_id.to_string(),
                    workspace: workspace.to_path_buf(),
                    keys: &["file_path"],
                    patch_body: false,
                })
                    as Box<dyn Tool>,
                "ApplyPatch" => Box::new(CheckpointGuard {
                    inner: tool,
                    session_id: session_id.to_string(),
                    workspace: workspace.to_path_buf(),
                    keys: &["patch"],
                    patch_body: true,
                }),
                _ => tool,
            }
        })
        .collect()
}

struct CheckpointGuard {
    inner: Box<dyn Tool>,
    session_id: String,
    workspace: PathBuf,
    keys: &'static [&'static str],
    patch_body: bool,
}

impl CheckpointGuard {
    /// Resolves an argument and returns it only when it stays inside the
    /// workspace; anything else is rejected by the guard wrapped underneath.
    fn target(&self, value: &str) -> Option<PathBuf> {
        if value.trim().is_empty() {
            return None;
        }
        let candidate = PathBuf::from(value);
        let absolute = if candidate.is_absolute() {
            candidate
        } else {
            self.workspace.join(candidate)
        };
        let resolved = if absolute.exists() {
            crate::agent_runtime::strip_verbatim(
                &fs::canonicalize(&absolute)
                    .unwrap_or_else(|_| crate::agent_runtime::normalize_path(&absolute)),
            )
        } else {
            crate::agent_runtime::normalize_path(&absolute)
        };

        let key = crate::agent_runtime::path_key(&resolved);
        let root_key = crate::agent_runtime::path_key(&self.workspace);
        let separator = if cfg!(windows) { '\\' } else { '/' };
        if key == root_key || key.starts_with(&format!("{root_key}{separator}")) {
            Some(resolved)
        } else {
            None
        }
    }
}

#[async_trait]
impl Tool for CheckpointGuard {
    fn name(&self) -> &str {
        self.inner.name()
    }

    fn description(&self) -> &str {
        self.inner.description()
    }

    fn input_schema(&self) -> Value {
        self.inner.input_schema()
    }

    fn permission_level(&self) -> cersei::tools::PermissionLevel {
        self.inner.permission_level()
    }

    fn category(&self) -> cersei::tools::ToolCategory {
        self.inner.category()
    }

    async fn execute(&self, input: Value, ctx: &ToolContext) -> ToolResult {
        for key in self.keys {
            let Some(value) = input.get(*key).and_then(Value::as_str) else {
                continue;
            };
            if self.patch_body {
                for target in crate::agent_runtime::patch_targets(value) {
                    if let Some(path) = self.target(&target) {
                        snapshot(&self.session_id, &self.workspace, &path);
                    }
                }
            } else if let Some(path) = self.target(value) {
                snapshot(&self.session_id, &self.workspace, &path);
            }
        }

        self.inner.execute(input, ctx).await
    }
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

fn root_of(state: &State<'_, AgentRuntime>) -> Result<PathBuf, String> {
    state
        .checkpoints_dir()
        .ok_or_else(|| "checkpoints-unavailable".to_string())
}

#[tauri::command]
pub fn checkpoints_list(
    state: State<'_, AgentRuntime>,
    session_id: String,
) -> Result<Vec<CheckpointTurn>, String> {
    Ok(list(&root_of(&state)?, &session_id))
}

#[tauri::command]
pub fn checkpoints_read(
    state: State<'_, AgentRuntime>,
    session_id: String,
    turn_id: String,
    path: String,
) -> Result<CheckpointDiff, String> {
    read(&root_of(&state)?, &session_id, &turn_id, &path)
}

#[tauri::command]
pub fn checkpoints_restore(
    state: State<'_, AgentRuntime>,
    session_id: String,
    turn_id: String,
) -> Result<RestoreReport, String> {
    restore(&root_of(&state)?, &session_id, &turn_id)
}

#[tauri::command]
pub fn checkpoints_remove(
    state: State<'_, AgentRuntime>,
    session_id: String,
    turn_id: String,
) -> Result<(), String> {
    remove(&root_of(&state)?, &session_id, &turn_id)
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let mut dir = std::env::temp_dir();
        dir.push(format!("cersei-cp-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn restore_rewinds_edits_and_removes_created_files() {
        let root = temp_dir("restore");
        let workspace = root.join("ws");
        fs::create_dir_all(&workspace).unwrap();
        let existing = workspace.join("a.txt");
        fs::write(&existing, "before\n").unwrap();
        let created = workspace.join("b.txt");

        let session = format!("restore-{}", std::process::id());
        begin(&root.join("cp"), &session, "do work");
        snapshot(&session, &workspace, &existing);
        fs::write(&existing, "after\n").unwrap();
        snapshot(&session, &workspace, &created);
        fs::write(&created, "new\n").unwrap();
        end(&session);

        let turns = list(&root.join("cp"), &session);
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0].files.len(), 2);

        let report = restore(&root.join("cp"), &session, &turns[0].turn_id).unwrap();
        assert_eq!(report.restored, 2);
        assert!(report.skipped.is_empty());
        assert_eq!(fs::read_to_string(&existing).unwrap(), "before\n");
        assert!(!created.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn diff_reads_both_sides_and_binary_is_flagged() {
        let root = temp_dir("diff");
        let workspace = root.join("ws");
        fs::create_dir_all(&workspace).unwrap();
        let file = workspace.join("code.ts");
        fs::write(&file, "const a = 1;\n").unwrap();

        let session = format!("diff-{}", std::process::id());
        begin(&root.join("cp"), &session, "edit");
        snapshot(&session, &workspace, &file);
        fs::write(&file, "const a = 2;\n").unwrap();
        end(&session);

        let turn = list(&root.join("cp"), &session).remove(0);
        let diff = read(
            &root.join("cp"),
            &session,
            &turn.turn_id,
            &turn.files[0].path,
        )
        .unwrap();
        assert!(!diff.binary);
        assert_eq!(diff.old_content, "const a = 1;\n");
        assert_eq!(diff.new_content, "const a = 2;\n");

        let binary = workspace.join("blob.bin");
        fs::write(&binary, [0u8, 1, 2]).unwrap();
        begin(&root.join("cp"), &session, "blob");
        snapshot(&session, &workspace, &binary);
        end(&session);
        let turns = list(&root.join("cp"), &session);
        let blob_turn = turns
            .iter()
            .find(|turn| turn.prompt == "blob")
            .expect("blob turn");
        assert!(blob_turn.files[0].skipped);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn snapshot_outside_the_active_turn_is_ignored() {
        let root = temp_dir("idle");
        let workspace = root.join("ws");
        fs::create_dir_all(&workspace).unwrap();
        let file = workspace.join("x.txt");
        fs::write(&file, "x").unwrap();

        let session = format!("idle-{}", std::process::id());
        snapshot(&session, &workspace, &file);
        assert!(list(&root.join("cp"), &session).is_empty());

        let _ = fs::remove_dir_all(&root);
    }
}
