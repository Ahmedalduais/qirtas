//! Real pseudo-terminal sessions backed by a native PTY (ConPTY on Windows).
//!
//! Each pane in the UI owns one session. Output is streamed to the webview as
//! `terminal://output` events; a session ends with `terminal://exit`.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use std::thread;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

pub struct TerminalSession {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct TerminalState {
    sessions: Mutex<HashMap<String, TerminalSession>>,
}

impl TerminalState {
    /// Kills every live shell; used when the app is about to exit.
    pub fn close_all(&self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for (_, mut session) in sessions.drain() {
                let _ = session.child.kill();
            }
        }
    }
}

#[derive(Clone, Serialize)]
struct OutputPayload {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct ExitPayload {
    id: String,
}

fn fail(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Expands a leading `~` and keeps the directory only when it really exists.
fn resolve_dir(input: Option<String>) -> Option<PathBuf> {
    let raw = input?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let expanded = if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        home_dir()
            .map(|home| home.join(rest))
            .unwrap_or_else(|| PathBuf::from(trimmed))
    } else if trimmed == "~" {
        home_dir().unwrap_or_else(|| PathBuf::from(trimmed))
    } else {
        PathBuf::from(trimmed)
    };

    if expanded.is_dir() {
        Some(expanded)
    } else {
        None
    }
}

fn home_dir() -> Option<PathBuf> {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(key)
        .map(PathBuf::from)
        .filter(|path| path.is_dir())
}

fn shell_command(shell: Option<&str>) -> CommandBuilder {
    let requested = shell.map(str::trim).filter(|value| !value.is_empty());

    // An explicitly selected shell wins over the environment variable.
    if let Some(value) = requested {
        let lower = value.to_ascii_lowercase();
        match lower.as_str() {
            "default" | "system" => {}
            "powershell" => {
                let mut command = CommandBuilder::new("powershell.exe");
                command.arg("-NoLogo");
                return command;
            }
            "pwsh" => {
                let mut command = CommandBuilder::new("pwsh.exe");
                command.arg("-NoLogo");
                return command;
            }
            "cmd" => return CommandBuilder::new("cmd.exe"),
            "wsl" => {
                let mut command = CommandBuilder::new("wsl.exe");
                command.arg("--cd");
                command.arg("~");
                return command;
            }
            "bash" => {
                let mut command = CommandBuilder::new("bash.exe");
                command.arg("-l");
                return command;
            }
            _ => {
                let mut command = CommandBuilder::new(value);
                command.arg("-l");
                return command;
            }
        }
    }

    if let Ok(custom) = std::env::var("CERSEI_SHELL")
        && !custom.trim().is_empty()
    {
        return CommandBuilder::new(custom);
    }

    #[cfg(windows)]
    {
        // PowerShell is the most useful default on Windows; it also ships on
        // every supported version, unlike pwsh.
        let mut command = CommandBuilder::new("powershell.exe");
        command.arg("-NoLogo");
        command
    }

    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "/bin/bash".to_string());
        let mut command = CommandBuilder::new(shell);
        command.arg("-l");
        command
    }
}

#[derive(Clone, Serialize)]
pub struct ShellInfo {
    id: String,
    label: String,
    path: String,
}

/// Returns the shells that are actually present on this machine so the
/// settings UI never offers a binary that cannot be launched.
#[tauri::command]
pub fn shell_list() -> Vec<ShellInfo> {
    let candidates: &[(&str, &str, &str)] = if cfg!(windows) {
        &[
            ("powershell", "Windows PowerShell", "powershell.exe"),
            ("pwsh", "PowerShell 7", "pwsh.exe"),
            ("cmd", "Command Prompt", "cmd.exe"),
            ("wsl", "WSL", "wsl.exe"),
            ("bash", "Git Bash", "bash.exe"),
        ]
    } else {
        &[
            ("default", "Default shell", "sh"),
            ("bash", "Bash", "bash"),
            ("zsh", "Zsh", "zsh"),
            ("fish", "Fish", "fish"),
        ]
    };

    candidates
        .iter()
        .filter_map(|(id, label, binary)| {
            find_in_path(binary).map(|path| ShellInfo {
                id: (*id).to_string(),
                label: (*label).to_string(),
                path,
            })
        })
        .collect()
}

fn find_in_path(binary: &str) -> Option<String> {
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            let candidate = dir.join(binary);
            if candidate.is_file() {
                return Some(candidate.display().to_string());
            }
        }
    }
    None
}

/// Spawns a shell for `id`. Re-opening an existing id replaces the old session.
#[tauri::command]
pub fn terminal_open(
    app: AppHandle,
    state: State<'_, TerminalState>,
    id: String,
    cwd: Option<String>,
    shell: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.max(2),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(fail)?;

    let mut command = shell_command(shell.as_deref());
    if let Some(dir) = resolve_dir(cwd) {
        command.cwd(dir);
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("CERSEI_TERMINAL", "1");

    // Clone the reader before spawning: a fast command can emit its output
    // before a reader cloned afterwards would be attached, and ConPTY drops it.
    let mut reader = pair.master.try_clone_reader().map_err(fail)?;
    let child = pair.slave.spawn_command(command).map_err(fail)?;
    drop(pair.slave);

    let writer = pair.master.take_writer().map_err(fail)?;

    {
        let mut sessions = state.sessions.lock().map_err(fail)?;
        if let Some(mut previous) = sessions.remove(&id) {
            let _ = previous.child.kill();
        }
        sessions.insert(
            id.clone(),
            TerminalSession {
                writer,
                master: pair.master,
                child,
            },
        );
    }

    let stream_id = id.clone();
    thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    let data = String::from_utf8_lossy(&buffer[..read]).to_string();
                    if app
                        .emit(
                            "terminal://output",
                            OutputPayload {
                                id: stream_id.clone(),
                                data,
                            },
                        )
                        .is_err()
                    {
                        break;
                    }
                }
                Err(_) => break,
            }
        }

        let _ = app.emit(
            "terminal://exit",
            ExitPayload {
                id: stream_id.clone(),
            },
        );
    });

    Ok(())
}

#[tauri::command]
pub fn terminal_write(
    state: State<'_, TerminalState>,
    id: String,
    data: String,
) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(fail)?;
    let session = sessions.get_mut(&id).ok_or("terminal session not found")?;
    session.writer.write_all(data.as_bytes()).map_err(fail)?;
    session.writer.flush().map_err(fail)
}

#[tauri::command]
pub fn terminal_resize(
    state: State<'_, TerminalState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(fail)?;
    let session = sessions.get(&id).ok_or("terminal session not found")?;
    session
        .master
        .resize(PtySize {
            rows: rows.max(2),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(fail)
}

#[tauri::command]
pub fn terminal_close(state: State<'_, TerminalState>, id: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(fail)?;
    if let Some(mut session) = sessions.remove(&id) {
        let _ = session.child.kill();
    }
    Ok(())
}

/// Closes every session whose id is not in `keep`. Used when a tab disappears
/// without the UI running its per-pane cleanup.
#[tauri::command]
pub fn terminal_prune(state: State<'_, TerminalState>, keep: Vec<String>) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(fail)?;
    let keep: std::collections::HashSet<&String> = keep.iter().collect();
    let stale: Vec<String> = sessions
        .keys()
        .filter(|id| !keep.contains(id))
        .cloned()
        .collect();

    for id in stale {
        if let Some(mut session) = sessions.remove(&id) {
            let _ = session.child.kill();
        }
    }
    Ok(())
}

/// Startup sanity check used by `cargo test`; not exposed to the webview.
#[cfg(test)]
fn pty_roundtrip() -> Result<String, String> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(fail)?;

    let mut command = if cfg!(windows) {
        let mut command = CommandBuilder::new("cmd.exe");
        command.arg("/Q");
        command
    } else {
        CommandBuilder::new("sh")
    };
    command.env("TERM", "xterm-256color");

    // Clone the reader/writer before spawning: a fast shell can emit its banner
    // before a reader attached afterwards, and ConPTY does not replay it.
    let reader = pair.master.try_clone_reader().map_err(fail)?;
    let mut writer = pair.master.take_writer().map_err(fail)?;
    let mut child = pair.slave.spawn_command(command).map_err(fail)?;
    drop(pair.slave);

    // `cmd /C echo` exits before ConPTY attaches, so drive an interactive shell
    // instead: this also covers the write path the UI uses.
    let newline = if cfg!(windows) { "\r\n" } else { "\n" };
    let _ = writer.write_all(format!("echo cersei-pty{newline}").as_bytes());
    let _ = writer.flush();

    // ConPTY keeps the read end open after the child exits, so a plain read
    // loop can block forever. Read on a worker and bound the wait.
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut reader = reader;
        let mut output = Vec::new();
        let mut buffer = [0u8; 1024];
        while let Ok(read) = reader.read(&mut buffer) {
            if read == 0 {
                break;
            }
            output.extend_from_slice(&buffer[..read]);
            if output.windows(10).any(|window| window == b"cersei-pty") {
                break;
            }
        }
        let _ = tx.send(output);
    });

    let output = rx
        .recv_timeout(std::time::Duration::from_secs(10))
        .unwrap_or_default();
    let _ = child.kill();
    Ok(String::from_utf8_lossy(&output).to_string())
}

#[cfg(test)]
mod tests {
    /// Spawns a real ConPTY and drives a shell over it.
    ///
    /// ConPTY needs an interactive console host, so this stays opt-in and
    /// bounded: headless or sandboxed Windows sessions never emit output and
    /// would otherwise block on `ClosePseudoConsole`. Run it from a desktop
    /// terminal after changing the terminal path:
    /// `CERSEI_LIVE_TESTS=1 cargo test real_pty_streams_output -- --nocapture`
    #[test]
    fn real_pty_streams_output() {
        if std::env::var_os("CERSEI_LIVE_TESTS").is_none() {
            eprintln!("skipping live ConPTY probe: set CERSEI_LIVE_TESTS=1 to run it");
            return;
        }
        let output = super::pty_roundtrip().expect("pty should start");
        assert!(
            output.contains("cersei-pty"),
            "unexpected output: {output:?}"
        );
    }

    #[test]
    fn missing_directory_falls_back() {
        assert!(super::resolve_dir(Some("~/definitely-not-a-real-dir-xyz".into())).is_none());
        assert!(super::resolve_dir(Some("   ".into())).is_none());
    }

    #[test]
    fn current_directory_resolves() {
        let cwd = std::env::current_dir().unwrap();
        assert_eq!(
            super::resolve_dir(Some(cwd.display().to_string())),
            Some(cwd)
        );
    }
}
