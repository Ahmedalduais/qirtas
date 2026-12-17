//! PowerShell tool used by the agent.
//!
//! The stock `cersei-tools` implementation has two problems on Windows:
//!
//! 1. `tokio::process::Command` does not pass `CREATE_NO_WINDOW`, so a GUI build
//!    flashes a console window for every shell call.
//! 2. Windows PowerShell 5.1 reports a native command that writes to stderr as
//!    `NativeCommandError` and exits with code 1, even when the command itself
//!    succeeded (`cargo build 2>&1 | Select-Object …` is the usual case).
//!
//! This wrapper keeps the same tool name/schema, hides the console window and
//! appends a small status probe that preserves the real exit code. The probe
//! distinguishes a genuine native failure from the cosmetic stderr error.

use std::process::Stdio;

use cersei::prelude::async_trait;
use cersei::tools::{PermissionLevel, Tool, ToolCategory, ToolContext, ToolResult};
use serde::Deserialize;
use serde_json::{Value, json};

pub struct PowerShellTool;

#[derive(Deserialize)]
struct Input {
    command: String,
    timeout: Option<u64>,
}

/// Keeps the process exit status meaningful after PowerShell's stderr noise.
///
/// `$?` is the status of the user's last statement, `$LASTEXITCODE` the status
/// of the last native command. If PowerShell failed only because it turned a
/// native command's stderr into an error record, the native command still
/// finished and the probe exits 0.
const STATUS_PROBE: &str = r#"
$cerseiOk = $?
$cerseiCode = $LASTEXITCODE
if ($cerseiOk) {
    if (($cerseiCode -is [int]) -and ($cerseiCode -ne 0)) { exit $cerseiCode }
    exit 0
}
if (($cerseiCode -is [int]) -and ($cerseiCode -ne 0)) { exit $cerseiCode }
if (($Error.Count -gt 0) -and ($Error[0].FullyQualifiedErrorId -like '*NativeCommandError*')) { exit 0 }
exit 1
"#;

/// Windows `CREATE_NO_WINDOW`. Prevents a console window in the GUI build.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[async_trait]
impl Tool for PowerShellTool {
    fn name(&self) -> &str {
        "PowerShell"
    }

    fn description(&self) -> &str {
        "Execute a PowerShell command. Available on Windows; on macOS/Linux uses pwsh if installed. \
         Commands run without opening a terminal window; stdout and stderr are returned as text."
    }

    fn permission_level(&self) -> PermissionLevel {
        PermissionLevel::Execute
    }

    fn category(&self) -> ToolCategory {
        ToolCategory::Shell
    }

    fn input_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "command": { "type": "string", "description": "PowerShell command to execute" },
                "timeout": { "type": "integer", "description": "Timeout in milliseconds (default 120000)" }
            },
            "required": ["command"]
        })
    }

    async fn execute(&self, input: Value, ctx: &ToolContext) -> ToolResult {
        let input: Input = match serde_json::from_value(input) {
            Ok(input) => input,
            Err(error) => return ToolResult::error(format!("Invalid input: {error}")),
        };

        let ps = if cfg!(windows) { "powershell" } else { "pwsh" };
        if !cfg!(windows) && which::which(ps).is_err() {
            return ToolResult::error(
                "PowerShell (pwsh) not found. Install with: brew install powershell",
            );
        }

        let timeout_ms = input.timeout.unwrap_or(120_000).clamp(1_000, 600_000);
        let script = format!("{}\n{}", input.command, STATUS_PROBE);

        let mut command = tokio::process::Command::new(ps);
        command
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &script,
            ])
            .current_dir(&ctx.working_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // A GUI app must opt out explicitly or Windows allocates a console.
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);

        // On timeout the future is dropped; kill the child with it instead
        // of leaving an orphan shell behind.
        command.kill_on_drop(true);

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => return ToolResult::error(format!("Failed to execute: {error}")),
        };
        let stdout = child.stdout.take().map(read_capped);
        let stderr = child.stderr.take().map(read_capped);

        let result =
            tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), async move {
                let (out, err, status) = tokio::join!(
                    async {
                        match stdout {
                            Some(future) => future.await,
                            None => Vec::new(),
                        }
                    },
                    async {
                        match stderr {
                            Some(future) => future.await,
                            None => Vec::new(),
                        }
                    },
                    child.wait(),
                );
                (out, err, status)
            })
            .await;

        match result {
            Ok((out_bytes, err_bytes, Ok(status))) => {
                let output_stdout = String::from_utf8_lossy(&out_bytes);
                let output_stderr = String::from_utf8_lossy(&err_bytes);
                let stdout = output_stdout.as_ref() as &str;
                let stderr = output_stderr.as_ref() as &str;
                let mut content = String::new();
                if !stdout.is_empty() {
                    content.push_str(stdout.trim_end_matches(['\r', '\n']));
                }
                if !stderr.is_empty() {
                    if !content.is_empty() {
                        content.push('\n');
                    }
                    content.push_str(stderr.trim_end_matches(['\r', '\n']));
                }

                if status.success() {
                    ToolResult::success(if content.is_empty() {
                        "(no output)".into()
                    } else {
                        content
                    })
                } else {
                    ToolResult::error(format!(
                        "Exit code {}\n{}",
                        status.code().unwrap_or(-1),
                        content
                    ))
                }
            }
            Ok((_, _, Err(error))) => ToolResult::error(format!("Failed to execute: {error}")),
            Err(_) => ToolResult::error(format!("Timed out after {timeout_ms}ms")),
        }
    }
}

/// Per-stream cap on buffered output. Reading past the cap keeps draining
/// (and discarding) so the child never blocks on a full pipe, but memory
/// stays bounded no matter how much the command prints.
const MAX_OUTPUT_BYTES: usize = 256 * 1024;

async fn read_capped<R: tokio::io::AsyncRead + Unpin>(mut reader: R) -> Vec<u8> {
    use tokio::io::AsyncReadExt;

    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match reader.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if buf.len() < MAX_OUTPUT_BYTES {
                    let take = (MAX_OUTPUT_BYTES - buf.len()).min(n);
                    buf.extend_from_slice(&chunk[..take]);
                }
            }
        }
    }
    buf
}
