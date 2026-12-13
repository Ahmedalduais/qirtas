//! MCP transports: stdio subprocess communication.

use crate::jsonrpc;
use cersei_types::*;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot, Mutex};

/// Windows `CREATE_NO_WINDOW`. A GUI build has no console of its own, so every
/// stdio server (`npx.cmd`, `node`, `uvx`, …) would otherwise flash a console
/// window; opening Settings → MCP connects several servers at once.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Stdio transport: communicates with an MCP server via stdin/stdout of a subprocess.
pub struct StdioTransport {
    child: Child,
    request_tx: mpsc::Sender<(jsonrpc::Request, Option<oneshot::Sender<serde_json::Value>>)>,
    next_id: AtomicU64,
    /// Last lines the server wrote to stderr. Bridges such as `mcp-remote`
    /// report rate limits and auth errors there instead of JSON-RPC.
    stderr: Arc<Mutex<VecDeque<String>>>,
    /// Set when the process is gone, so later calls fail immediately instead
    /// of waiting for the request timeout.
    closed: Arc<AtomicBool>,
}

/// Fail every in-flight request with the server's stderr tail.
///
/// Without this a dead server leaves callers waiting for the full request
/// timeout with no clue what happened.
async fn fail_pending(
    pending: &Mutex<HashMap<u64, oneshot::Sender<serde_json::Value>>>,
    stderr: &Mutex<VecDeque<String>>,
    reason: &str,
) {
    let tail = stderr
        .lock()
        .await
        .iter()
        .cloned()
        .collect::<Vec<_>>()
        .join(" | ");

    let mut pending = pending.lock().await;
    if pending.is_empty() {
        return;
    }

    let message = if tail.is_empty() {
        reason.to_string()
    } else {
        format!("{reason}. stderr: {tail}")
    };

    for (_, tx) in pending.drain() {
        let _ = tx.send(serde_json::json!({
            "error": { "code": -32000, "message": message.clone() }
        }));
    }
}

impl StdioTransport {
    /// Spawn a subprocess and start the JSON-RPC transport.
    pub async fn spawn(
        command: &str,
        args: &[String],
        env: &HashMap<String, String>,
    ) -> Result<Self> {
        let mut cmd = Command::new(command);
        cmd.args(args)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        for (k, v) in env {
            cmd.env(k, v);
        }

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| {
            CerseiError::Mcp(format!("Failed to spawn MCP server '{}': {}", command, e))
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| CerseiError::Mcp("Failed to get stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| CerseiError::Mcp("Failed to get stdout".into()))?;
        let stderr = child.stderr.take();

        // Pending requests: id → response channel
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<serde_json::Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let pending_clone = Arc::clone(&pending);

        // Bridges such as `mcp-remote` report rate limits, auth failures and
        // crash traces on stderr while stdout stays silent. Keep the tail so a
        // timeout can explain itself instead of reporting a bare 60s wait.
        let stderr_buf: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
        let closed = Arc::new(AtomicBool::new(false));

        if let Some(stderr) = stderr {
            let buffer = Arc::clone(&stderr_buf);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line).await {
                        Ok(0) => break,
                        Ok(_) => {
                            let trimmed = line.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            let mut buffer = buffer.lock().await;
                            if buffer.len() >= 40 {
                                buffer.pop_front();
                            }
                            buffer.push_back(trimmed.to_string());
                        }
                        Err(_) => break,
                    }
                }
            });
        }

        // Stdout reader task
        let stderr_for_stdout = Arc::clone(&stderr_buf);
        let closed_for_stdout = Arc::clone(&closed);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();

            loop {
                line.clear();
                match reader.read_line(&mut line).await {
                    Ok(0) => {
                        closed_for_stdout.store(true, Ordering::SeqCst);
                        fail_pending(
                            &pending_clone,
                            &stderr_for_stdout,
                            "MCP server closed stdout (the process exited)",
                        )
                        .await;
                        break;
                    }
                    Ok(_) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(resp) = serde_json::from_str::<jsonrpc::Response>(trimmed) {
                            if let Some(id) = resp.id.as_ref().and_then(|v| v.as_u64()) {
                                let mut pending = pending_clone.lock().await;
                                if let Some(tx) = pending.remove(&id) {
                                    if let Some(result) = resp.result {
                                        let _ = tx.send(result);
                                    } else if let Some(err) = resp.error {
                                        let _ = tx.send(serde_json::json!({
                                            "error": {"code": err.code, "message": err.message}
                                        }));
                                    }
                                }
                            }
                            // Notifications (no id) are silently consumed
                        }
                    }
                    Err(_) => {
                        closed_for_stdout.store(true, Ordering::SeqCst);
                        fail_pending(
                            &pending_clone,
                            &stderr_for_stdout,
                            "MCP server stdout read failed",
                        )
                        .await;
                        break;
                    }
                }
            }
        });

        // Request sender channel
        let (request_tx, mut request_rx) =
            mpsc::channel::<(jsonrpc::Request, Option<oneshot::Sender<serde_json::Value>>)>(64);

        let pending_for_writer = Arc::clone(&pending);
        let stderr_for_writer = Arc::clone(&stderr_buf);
        let closed_for_writer = Arc::clone(&closed);

        // Stdin writer task
        tokio::spawn(async move {
            let mut stdin = stdin;
            while let Some((req, resp_tx)) = request_rx.recv().await {
                // Register pending response handler
                if let (Some(tx), Some(id)) = (resp_tx, req.id.as_u64()) {
                    pending_for_writer.lock().await.insert(id, tx);
                }

                // Write request as JSON line
                let mut json = serde_json::to_string(&req).unwrap_or_default();
                json.push('\n');
                let written = stdin.write_all(json.as_bytes()).await.is_ok()
                    && stdin.flush().await.is_ok();
                if !written {
                    closed_for_writer.store(true, Ordering::SeqCst);
                    fail_pending(
                        &pending_for_writer,
                        &stderr_for_writer,
                        "MCP server stopped reading stdin (the process exited)",
                    )
                    .await;
                    break;
                }
            }
        });

        Ok(Self {
            child,
            request_tx,
            next_id: AtomicU64::new(1),
            stderr: stderr_buf,
            closed,
        })
    }

    /// Send a JSON-RPC request and wait for the response.
    pub async fn request(
        &mut self,
        method: &str,
        params: Option<serde_json::Value>,
    ) -> Result<serde_json::Value> {
        if self.closed.load(Ordering::SeqCst) {
            let tail = self
                .stderr
                .lock()
                .await
                .iter()
                .cloned()
                .collect::<Vec<_>>()
                .join(" | ");
            let mut message = format!("MCP server is not running (request '{method}' was not sent)");
            if !tail.is_empty() {
                message.push_str(&format!(". Server stderr: {tail}"));
            }
            return Err(CerseiError::Mcp(message));
        }

        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let req = jsonrpc::Request::new(id, method, params);

        let (resp_tx, resp_rx) = oneshot::channel();

        self.request_tx
            .send((req, Some(resp_tx)))
            .await
            .map_err(|_| CerseiError::Mcp("Transport channel closed".into()))?;

        let result = match tokio::time::timeout(std::time::Duration::from_secs(60), resp_rx).await {
            Ok(Ok(value)) => value,
            Ok(Err(_)) => return Err(CerseiError::Mcp("Response channel dropped".into())),
            Err(_) => {
                // A silent server is usually a bridge printing its problem on
                // stderr, so surface that text instead of a bare timeout.
                let tail = self
                    .stderr
                    .lock()
                    .await
                    .iter()
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(" | ");
                let mut message = format!("MCP request '{}' timed out (60s)", method);
                if !tail.is_empty() {
                    message.push_str(&format!(". Server stderr: {tail}"));
                }
                return Err(CerseiError::Mcp(message));
            }
        };

        // Check for error response
        if let Some(err) = result.get("error") {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("Unknown error");
            return Err(CerseiError::Mcp(format!("MCP error: {}", msg)));
        }

        Ok(result)
    }

    /// Send a JSON-RPC notification (no response expected).
    pub async fn notify(&mut self, method: &str, params: Option<serde_json::Value>) -> Result<()> {
        let req = jsonrpc::Request::notification(method, params);

        self.request_tx
            .send((req, None))
            .await
            .map_err(|_| CerseiError::Mcp("Transport channel closed".into()))?;

        Ok(())
    }
}

impl Drop for StdioTransport {
    fn drop(&mut self) {
        // Kill the child process when transport is dropped
        let _ = self.child.start_kill();
    }
}
