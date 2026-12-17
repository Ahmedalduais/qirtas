//! Agent runtime: one cersei [`Agent`] per chat session, streamed to the UI.
//!
//! The webview talks to this module through four commands (`agent_start`,
//! `agent_cancel`, `agent_inject`, `agent_respond_permission`) and receives a
//! single event stream on `agent://event`. Every payload uses the same shape as
//! `AgentEventEnvelope` in `src/lib/agent.ts`.
//!
//! Two cersei 0.2.6 limitations are worth knowing:
//! - the stream control channel is not polled, so cancellation goes through
//!   `Agent::cancel()` and injected messages are queued as follow-up turns;
//! - `permission_policy` runs inside the turn, so an async policy here emits
//!   `permissionRequired` itself and waits for `agent_respond_permission`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cersei::mcp::{McpClient, McpServerConfig};
use cersei::prelude::async_trait;
use cersei::provider::{CompletionRequest, CompletionStream, Provider, ProviderCapabilities};
use cersei::tools::permissions::{
    AllowAll, AllowReadOnly, DenyAll, PermissionDecision, PermissionPolicy, PermissionRequest,
};
use cersei::tools::{PermissionLevel, Tool, ToolContext, ToolResult};
use cersei::types::{CerseiError, ContentBlock, Message, StopReason, StreamEvent, Usage};
use cersei::{Agent, AgentEvent, CompactReason, Gemini, OpenAi, WarningState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::oneshot;

use crate::edit_tool::TolerantEditTool;
use crate::shell_tool::PowerShellTool;

pub const EVENT_NAME: &str = "agent://event";

/* ------------------------------------------------------------------ */
/* Wire contract                                                       */
/* ------------------------------------------------------------------ */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStartRequest {
    pub session_id: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub provider: ProviderInput,
    #[serde(default)]
    pub config: RuntimeConfig,
    /// Images and files picked in the composer. The runtime turns them into
    /// provider content blocks or inlines text files into the prompt.
    #[serde(default)]
    pub attachments: Vec<AttachmentInput>,
}

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInput {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub mime: String,
    /// Base64-encoded bytes, without a `data:` prefix.
    #[serde(default)]
    pub data: String,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInput {
    pub kind: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub model: String,
    /// Extra request headers from the provider settings (gateway tokens,
    /// required custom headers). Sent with every model request.
    #[serde(default)]
    pub headers: Vec<ProviderHeaderInput>,
}

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHeaderInput {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeConfig {
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default = "default_policy")]
    pub permission_policy: String,
    #[serde(default = "default_max_turns")]
    pub max_turns: u32,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub thinking_budget: Option<u32>,
    /// Named depth (`off`/`low`/`medium`/`high`/`max`) for effort-style
    /// providers. When present it wins over the legacy numeric budget.
    #[serde(default)]
    pub thinking_level: Option<String>,
    #[serde(default = "default_true")]
    pub auto_compact: bool,
    #[serde(default = "default_threshold")]
    pub compact_threshold: f64,
    #[serde(default)]
    pub system_prompt: String,
    /// How the profile prompt combines with the fixed base contract:
    /// `merge` (profile first, then the contract) or `append` (base first).
    #[serde(default = "default_prompt_mode")]
    pub prompt_mode: String,
    #[serde(default)]
    pub language: Option<String>,
    /// Extra skill folders configured in Settings → MCP & skills.
    #[serde(default)]
    pub skill_roots: Vec<String>,
    /// Skill names the user turned off in Settings.
    #[serde(default)]
    pub disabled_skills: Vec<String>,
    /// Skills this agent may load. Only meaningful when `skills_mode` is
    /// `"selected"`.
    #[serde(default)]
    pub allowed_skills: Vec<String>,
    /// `"all"` (every enabled skill) or `"selected"` (exactly `allowed_skills`).
    #[serde(default = "default_scope")]
    pub skills_mode: String,
    /// Enabled MCP servers from Settings → MCP & skills.
    #[serde(default)]
    pub mcp_servers: Vec<crate::mcp::McpServerInput>,
    /// MCP server names this agent may call. Only meaningful when `mcp_mode` is
    /// `"selected"`.
    #[serde(default)]
    pub allowed_mcp_servers: Vec<String>,
    /// `"all"` (every enabled server) or `"selected"` (exactly the list).
    #[serde(default = "default_scope")]
    pub mcp_mode: String,
    /// Standing-instruction layers: `managed`, `user`, `project`, `local`,
    /// `agents`, `memory`.
    #[serde(default = "default_memory_layers")]
    pub memory_layers: Vec<String>,
    /// Optional persistent memory graph.
    #[serde(default)]
    pub graph_memory: Option<GraphMemoryConfig>,
    /// The memory backend this agent uses (`full`, `graph`, `flat`, `custom`)
    /// plus its storage path. Missing means the agent inherits the app default.
    #[serde(default)]
    pub memory_backend: Option<MemoryBackendConfig>,
}

#[derive(Deserialize, Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryBackendConfig {
    /// `full` | `graph` | `flat` | `custom`.
    #[serde(default)]
    pub kind: String,
    /// Graph file or flat memory directory, depending on `kind`.
    #[serde(default)]
    pub path: String,
}

impl Default for MemoryBackendConfig {
    fn default() -> Self {
        Self {
            kind: "full".into(),
            path: crate::memory::DEFAULT_GRAPH_PATH.into(),
        }
    }
}

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct GraphMemoryConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub path: String,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            tools: Vec::new(),
            permission_policy: default_policy(),
            max_turns: default_max_turns(),
            max_tokens: default_max_tokens(),
            temperature: None,
            thinking_budget: None,
            thinking_level: None,
            auto_compact: true,
            compact_threshold: default_threshold(),
            system_prompt: String::new(),
            prompt_mode: default_prompt_mode(),
            language: None,
            skill_roots: Vec::new(),
            disabled_skills: Vec::new(),
            allowed_skills: Vec::new(),
            mcp_servers: Vec::new(),
            allowed_mcp_servers: Vec::new(),
            skills_mode: default_scope(),
            mcp_mode: default_scope(),
            memory_layers: default_memory_layers(),
            graph_memory: None,
            memory_backend: None,
        }
    }
}

fn default_memory_layers() -> Vec<String> {
    ["managed", "user", "project", "local", "agents", "memory"]
        .iter()
        .map(|layer| layer.to_string())
        .collect()
}

fn default_policy() -> String {
    "ask".into()
}
fn default_prompt_mode() -> String {
    "merge".into()
}
fn default_scope() -> String {
    crate::agents::SCOPE_ALL.into()
}
fn default_max_turns() -> u32 {
    40
}
fn default_max_tokens() -> u32 {
    16_000
}
fn default_true() -> bool {
    true
}
fn default_threshold() -> f64 {
    0.8
}

/// Turns composer attachments into provider content blocks.
///
/// Images and PDFs travel as base64 blocks so the model sees the actual file.
/// Text-like files are decoded and appended to the prompt; a provider that
/// ignores inline documents still gets readable source. Anything binary and
/// unsupported is listed by name instead of silently dropped.
fn prepare_attachments(inputs: &[AttachmentInput]) -> (String, Vec<ContentBlock>) {
    use base64::Engine as _;

    let mut notes = String::new();
    let mut blocks: Vec<ContentBlock> = Vec::new();

    for input in inputs {
        let name = if input.name.trim().is_empty() {
            "attachment"
        } else {
            input.name.trim()
        };
        let encoded = input.data.trim();
        if encoded.is_empty() {
            continue;
        }
        let bytes = match base64::engine::general_purpose::STANDARD.decode(encoded) {
            Ok(bytes) => bytes,
            Err(_) => {
                notes.push_str(&format!("\n- {name}: unreadable attachment"));
                continue;
            }
        };
        let mime = if input.mime.trim().is_empty() {
            "application/octet-stream"
        } else {
            input.mime.trim()
        };

        if mime.starts_with("image/") || mime == "application/pdf" {
            blocks.push(if mime == "application/pdf" {
                ContentBlock::document_base64(mime, encoded.to_string())
            } else {
                ContentBlock::image_base64(mime, encoded.to_string())
            });
            notes.push_str(&format!("\n- attached file: {name} ({mime})"));
            continue;
        }

        match String::from_utf8(bytes) {
            Ok(text) if !text.contains('\u{0}') => {
                notes.push_str(&format!(
                    "\n\n### Attached file: {name}\n\n```\n{}\n```\n",
                    text.trim_end()
                ));
            }
            _ => notes.push_str(&format!(
                "\n- {name}: binary file not attached (unsupported type {mime})"
            )),
        }
    }

    (notes, blocks)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionInfo {
    pub session_id: String,
    pub provider: String,
    pub model: String,
    /// True when an existing conversation was continued instead of rebuilt.
    pub reused: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEventEnvelope {
    pub session_id: String,
    pub seq: u64,
    pub event: AgentWireEvent,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageWire {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub cost_usd: Option<f64>,
}

impl From<&Usage> for UsageWire {
    fn from(usage: &Usage) -> Self {
        Self {
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            total_tokens: usage.total(),
            cost_usd: usage.cost_usd,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WireQuestion {
    pub question: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub options: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AgentWireEvent {
    SessionStarted {
        provider: String,
        model: String,
    },
    TextDelta {
        delta: String,
    },
    ThinkingDelta {
        delta: String,
    },
    ToolStart {
        id: String,
        name: String,
        input: Value,
    },
    ToolPermission {
        id: String,
        name: String,
        level: String,
    },
    ToolEnd {
        id: String,
        name: String,
        result: String,
        is_error: bool,
        duration_ms: u64,
        /// Structured tool-result metadata (skill name/format, read ranges, …).
        #[serde(skip_serializing_if = "Option::is_none")]
        metadata: Option<Value>,
        /// RTK output compression metrics, when the runtime compressed the result.
        #[serde(skip_serializing_if = "Option::is_none")]
        compression: Option<Value>,
    },
    PermissionRequired {
        request_id: String,
        tool_name: String,
        tool_input: Value,
        description: String,
        level: String,
    },
    /// The agent asked one or more questions and is waiting for the answer.
    QuestionAsked {
        request_id: String,
        questions: Vec<WireQuestion>,
    },
    TurnStart {
        turn: u32,
    },
    TurnComplete {
        turn: u32,
        stop_reason: String,
        usage: UsageWire,
    },
    ModelRequest {
        turn: u32,
        message_count: usize,
        token_estimate: u64,
    },
    ModelResponse {
        turn: u32,
        model: String,
    },
    TokenWarning {
        pct_used: f64,
        state: String,
    },
    CompactStart {
        reason: String,
        messages_before: usize,
    },
    CompactEnd {
        messages_after: usize,
        tokens_freed: u64,
    },
    CostUpdate {
        turn_cost: f64,
        cumulative_cost: f64,
        input_tokens: u64,
        output_tokens: u64,
    },
    Status {
        message: String,
    },
    Error {
        message: String,
    },
    Cancelled,
    Complete {
        text: String,
        turns: u32,
        stop_reason: String,
        usage: UsageWire,
        tool_calls: u32,
    },
    SessionLoaded {
        id: String,
        message_count: usize,
    },
    SessionSaved {
        id: String,
    },
    SubAgentSpawned {
        agent_id: String,
        prompt: String,
    },
    SubAgentComplete {
        agent_id: String,
        text: String,
        turns: u32,
    },
    HookFired {
        event: String,
        hook: String,
    },
    HookBlocked {
        event: String,
        hook: String,
        reason: String,
    },
    Injected {
        message: String,
        queued: bool,
    },
    /// Follow-up messages that never started because the turn ended first.
    InjectDropped {
        count: usize,
    },
    /// An agent proposed a profile change; the UI reviews it before saving.
    ProfileProposal {
        profile: Value,
        existing: Option<Value>,
        action: String,
        warnings: Vec<String>,
    },
}

/* ------------------------------------------------------------------ */
/* Session state                                                       */
/* ------------------------------------------------------------------ */

struct SessionHandle {
    agent: Arc<Agent>,
    provider: String,
    model: String,
    /// Provider/model/options fingerprint; a different one rebuilds the agent.
    signature: String,
    /// Monotonic event counter, shared across turns of the same session.
    seq: Arc<AtomicU64>,
    running: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    queue: Arc<Mutex<VecDeque<QueuedTurn>>>,
    /// Set when the user deletes the session: the run must not write it back.
    discard: Arc<AtomicBool>,
    /// Serialises the final transcript write with deletion, so a delete can
    /// never be undone by a turn that was already finishing.
    persist: Arc<Mutex<()>>,
}

/// A message the user sent while a turn was running.
#[derive(Clone)]
struct QueuedTurn {
    prompt: String,
    attachments: Vec<ContentBlock>,
}

#[derive(Clone)]
struct ExistingSession {
    provider: String,
    model: String,
    signature: String,
    seq: Arc<AtomicU64>,
    agent: Arc<Agent>,
    running: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    queue: Arc<Mutex<VecDeque<QueuedTurn>>>,
    discard: Arc<AtomicBool>,
    persist: Arc<Mutex<()>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionStatus {
    pub session_id: String,
    pub provider: String,
    pub model: String,
    pub running: bool,
    /// Enforced plan mode. It lives in `plan::ACTIVE`, not in the UI, so a
    /// webview reload has to read it back instead of assuming it is off.
    pub plan_mode: bool,
}

/// A pending permission request: owner session id plus the decision channel.
type PendingDecisions = Arc<Mutex<HashMap<String, (String, oneshot::Sender<PermissionDecision>)>>>;

/// A pending `AskUserQuestion`: owner session id plus the answer channel.
type PendingAnswers = Arc<Mutex<HashMap<String, (String, oneshot::Sender<String>)>>>;

#[derive(Default)]
pub struct AgentRuntime {
    sessions: Mutex<HashMap<String, SessionHandle>>,
    /// Tool-call id -> (session id, waiter) for an interactive decision.
    pending: PendingDecisions,
    /// Question id -> (session id, waiter) for `AskUserQuestion`.
    answers: PendingAnswers,
    /// Folder for the JSONL transcripts that survive an app restart.
    store_dir: Mutex<Option<PathBuf>>,
    /// Folder for the pre-write snapshots that power "undo this turn".
    checkpoints_dir: Mutex<Option<PathBuf>>,
    /// Tool names approved "for this session", keyed by session id. Kept
    /// outside the agent so rebuilding it (new key, model or tools) does not
    /// make the user approve the same tool again.
    allowed_tools: Mutex<HashMap<String, Arc<Mutex<HashSet<String>>>>>,
    /// Session ids with an `agent_start` currently building. Reserved before
    /// any await so two overlapping starts can never both pass the running
    /// check and spawn competing runs against one transcript.
    starting: Arc<Mutex<HashSet<String>>>,
}

/// RAII release of a start reservation (see `AgentRuntime::starting`).
struct StartReservation {
    starting: Arc<Mutex<HashSet<String>>>,
    session_id: String,
}

impl Drop for StartReservation {
    fn drop(&mut self) {
        if let Ok(mut starting) = self.starting.lock() {
            starting.remove(&self.session_id);
        }
    }
}

impl AgentRuntime {
    /// Called once at startup once the app data folder is known.
    pub fn set_store_dir(&self, dir: PathBuf) {
        if let Ok(mut slot) = self.store_dir.lock() {
            *slot = Some(dir);
        }
    }

    /// Where per-turn file snapshots are kept.
    pub fn set_checkpoints_dir(&self, dir: PathBuf) {
        if let Ok(mut slot) = self.checkpoints_dir.lock() {
            *slot = Some(dir);
        }
    }

    pub fn checkpoints_dir(&self) -> Option<PathBuf> {
        self.checkpoints_dir.lock().ok()?.clone()
    }

    fn store_path(&self, session_id: &str) -> Option<PathBuf> {
        let dir = self.store_dir.lock().ok()?.clone()?;
        let safe: String = session_id
            .chars()
            .map(|ch| {
                if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                    ch
                } else {
                    '_'
                }
            })
            .collect();
        Some(dir.join(format!("{safe}.jsonl")))
    }

    /// Folder that holds the JSONL transcripts, once startup has set it.
    pub fn sessions_dir(&self) -> Option<PathBuf> {
        self.store_dir.lock().ok()?.clone()
    }

    /// Path of one transcript, using the same sanitising as the writer.
    pub fn store_path_for(&self, session_id: &str) -> Option<PathBuf> {
        self.store_path(session_id)
    }

    /// The "allowed for this session" set for one chat, created on first use.
    fn allowed_for(&self, session_id: &str) -> Arc<Mutex<HashSet<String>>> {
        let mut map = self
            .allowed_tools
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Arc::clone(
            map.entry(session_id.to_string())
                .or_insert_with(|| Arc::new(Mutex::new(HashSet::new()))),
        )
    }

    /// Forgets the approvals of a session that was closed or deleted.
    fn forget_allowed(&self, session_id: &str) {
        if let Ok(mut map) = self.allowed_tools.lock() {
            map.remove(session_id);
        }
    }

    pub fn close_all(&self) {
        if let Ok(sessions) = self.sessions.lock() {
            for handle in sessions.values() {
                handle.cancelled.store(true, Ordering::SeqCst);
                handle.agent.cancel();
            }
        }
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
        if let Ok(mut answers) = self.answers.lock() {
            answers.clear();
        }
        if let Ok(mut allowed) = self.allowed_tools.lock() {
            allowed.clear();
        }
    }

    /// Cancels a live session and makes sure its transcript is not written back.
    ///
    /// `agent_close` alone keeps the file: closing a tab is supposed to leave a
    /// resumable session behind. Deleting is different, so this sets `discard`
    /// under the same lock the writer takes, removes the file, and only then
    /// releases the lock. A turn finishing at that moment either skips its save
    /// or is already done when the delete lands.
    pub fn discard_session(&self, session_id: &str) {
        self.forget_allowed(session_id);
        let handle = self
            .sessions
            .lock()
            .ok()
            .and_then(|mut sessions| sessions.remove(session_id));
        let Some(handle) = handle else {
            return;
        };
        let guard = handle
            .persist
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        handle.discard.store(true, Ordering::SeqCst);
        handle.cancelled.store(true, Ordering::SeqCst);
        handle.agent.cancel();
        if let Some(path) = self.store_path(session_id) {
            let _ = std::fs::remove_file(path);
        }
        drop(guard);
        self.drop_pending_for(session_id);
        crate::plan::clear(session_id);
    }

    fn drop_pending_for(&self, session_id: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.retain(|_, (session, _)| session != session_id);
        }
        if let Ok(mut answers) = self.answers.lock() {
            answers.retain(|_, (session, _)| session != session_id);
        }
    }
}

#[derive(Clone)]
pub(crate) struct EventSink {
    app: AppHandle,
    session_id: String,
    seq: Arc<AtomicU64>,
}

impl EventSink {
    pub(crate) fn new(app: &AppHandle, session_id: &str, seq: Arc<AtomicU64>) -> Self {
        Self {
            app: app.clone(),
            session_id: session_id.to_string(),
            seq,
        }
    }

    pub(crate) fn emit(&self, event: AgentWireEvent) {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst);
        let _ = self.app.emit(
            EVENT_NAME,
            AgentEventEnvelope {
                session_id: self.session_id.clone(),
                seq,
                event,
            },
        );
    }
}

/* ------------------------------------------------------------------ */
/* Provider, tools, permissions                                        */
/* ------------------------------------------------------------------ */

/// How long the provider may stay silent before the turn fails instead of
/// hanging forever: no response headers, or a stream that stopped mid-answer.
const PROVIDER_IDLE_TIMEOUT: Duration = Duration::from_secs(120);

/// A provider wrapper that turns a dead connection into a stream error.
///
/// Without it a dropped socket leaves the composer spinning with no error and
/// no way forward except `Stop`. The timeout covers both the first byte and the
/// gap between later chunks.
struct IdleTimeoutProvider {
    inner: Box<dyn Provider>,
    idle: Duration,
}

impl IdleTimeoutProvider {
    fn new(inner: Box<dyn Provider>) -> Self {
        Self {
            inner,
            idle: PROVIDER_IDLE_TIMEOUT,
        }
    }
}

#[async_trait]
impl Provider for IdleTimeoutProvider {
    fn name(&self) -> &str {
        self.inner.name()
    }

    fn context_window(&self, model: &str) -> u64 {
        self.inner.context_window(model)
    }

    fn capabilities(&self, model: &str) -> ProviderCapabilities {
        self.inner.capabilities(model)
    }

    async fn complete(
        &self,
        request: CompletionRequest,
    ) -> cersei::types::Result<CompletionStream> {
        let idle = self.idle;
        let stream = tokio::time::timeout(idle, self.inner.complete(request))
            .await
            .map_err(|_| {
                CerseiError::Provider(format!(
                    "provider did not respond within {}s",
                    idle.as_secs()
                ))
            })??;

        // `complete` can return before the body starts, so guard every chunk.
        let mut rx = stream.into_receiver();
        let (tx, out) = tokio::sync::mpsc::channel(64);
        tokio::spawn(async move {
            loop {
                match tokio::time::timeout(idle, rx.recv()).await {
                    Ok(Some(event)) => {
                        if tx.send(event).await.is_err() {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(_) => {
                        let _ = tx
                            .send(StreamEvent::Error {
                                message: format!("provider stream stalled for {}s", idle.as_secs()),
                            })
                            .await;
                        break;
                    }
                }
            }
        });
        Ok(CompletionStream::new(out))
    }
}

fn build_provider(input: &ProviderInput) -> Result<Box<dyn Provider>, String> {
    // A local Ollama server ignores auth, but the OpenAI client always sends an
    // Authorization header, so an empty key would fail the check below.
    let key = if input.kind == "ollama" && input.api_key.trim().is_empty() {
        "ollama"
    } else {
        input.api_key.trim()
    };
    if key.is_empty() {
        return Err(format!(
            "no API key configured for the {} provider",
            input.kind
        ));
    }

    let base = input.base_url.trim().trim_end_matches('/');
    let model = input.model.trim();
    let headers: Vec<(String, String)> = input
        .headers
        .iter()
        .map(|header| (header.name.trim().to_string(), header.value.clone()))
        .filter(|(name, _)| !name.is_empty())
        .collect();

    let provider: Box<dyn Provider> = match input.kind.as_str() {
        "google" => {
            let mut builder = Gemini::builder().api_key(key);
            if !base.is_empty() {
                builder = builder.base_url(base);
            }
            if !model.is_empty() {
                builder = builder.model(model);
            }
            for (name, value) in &headers {
                builder = builder.header(name.clone(), value.clone());
            }
            let provider = builder.build().map_err(|error| error.to_string())?;
            Box::new(provider)
        }
        // Grok and custom endpoints both speak the OpenAI wire format.
        _ => {
            let mut builder = OpenAi::builder().api_key(key);
            if !base.is_empty() {
                builder = builder.base_url(base);
            }
            if !model.is_empty() {
                builder = builder.model(model);
            }
            for (name, value) in &headers {
                builder = builder.header(name.clone(), value.clone());
            }
            let provider = builder.build().map_err(|error| error.to_string())?;
            Box::new(provider)
        }
    };

    Ok(Box::new(IdleTimeoutProvider::new(provider)))
}

/// The agent runner falls back to `claude-sonnet-4-6` when its own model is
/// unset, even when the attached provider is Gemini, so every session must hand
/// the agent an explicit id. An empty setting falls back to the provider's own
/// default rather than to an Anthropic model that the endpoint cannot serve.
fn agent_model(kind: &str, model: &str) -> String {
    let model = model.trim();
    if !model.is_empty() {
        return model.to_string();
    }
    match kind {
        "google" => "gemini-3.1-pro-preview".to_string(),
        // Kilo's anonymous key has no paid-model access, so fall back to a
        // free route instead of an OpenAI id the gateway cannot serve.
        "openkilo" => "nvidia/nemotron-3.5-lightning:free".to_string(),
        // Ollama has no hosted default; this is the smallest model most setups
        // already pull. The user can replace it in Settings.
        "ollama" => "llama3.2".to_string(),
        _ => "gpt-5.4-2026-03-05".to_string(),
    }
}

/// Upstream capacity spikes (429/503) are worth retrying; a malformed request or
/// a missing model is not.
fn is_transient_failure(message: &str) -> bool {
    const MARKERS: [&str; 18] = [
        "429",
        "503",
        "unavailable",
        "resource_exhausted",
        "high demand",
        "overloaded",
        "try again later",
        // Connection-level failures (DNS, refused, reset, timeouts): the
        // provider is unreachable right now, not misconfigured — retrying
        // with backoff is what other clients (OpenCode) do.
        "error sending request",
        "failed to connect",
        "connection refused",
        "connection reset",
        "connection closed",
        "timed out",
        "timeout",
        "dns error",
        "name or service not known",
        "network is unreachable",
        "broken pipe",
    ];
    let lower = message.to_ascii_lowercase();
    MARKERS.iter().any(|marker| lower.contains(marker))
}

/// Keeps file tools inside the selected workspace.
///
/// cersei's `Read`, `Glob`, and `Grep` accept any absolute path, so a model can
/// wander into `C:\Users` and the scan looks like a hang. The write tools are
/// just as permissive: `FileWriteTool` calls `pfs::write_file` on whatever path
/// it is given. Paths that resolve outside the workspace are refused with a
/// message the model can act on.
struct WorkspaceGuard {
    inner: Box<dyn Tool>,
    root: PathBuf,
    root_key: String,
    keys: &'static [&'static str],
    /// `ApplyPatch` has no path argument; its targets live in the diff body.
    patch_body: bool,
}

impl WorkspaceGuard {
    fn new(inner: Box<dyn Tool>, root: &Path, keys: &'static [&'static str]) -> Self {
        Self::build(inner, root, keys, false)
    }

    /// Guards `ApplyPatch`, whose `patch` string names every file it touches.
    fn for_patch(inner: Box<dyn Tool>, root: &Path) -> Self {
        Self::build(inner, root, &["patch"], true)
    }

    fn build(
        inner: Box<dyn Tool>,
        root: &Path,
        keys: &'static [&'static str],
        patch_body: bool,
    ) -> Self {
        // Canonicalizing the root makes the comparison match what `execute`
        // produces for an existing file (which also goes through canonicalize).
        let root =
            strip_verbatim(&std::fs::canonicalize(root).unwrap_or_else(|_| normalize_path(root)));
        let root_key = path_key(&root);
        Self {
            inner,
            root,
            root_key,
            keys,
            patch_body,
        }
    }

    fn accepts(&self, key: &str) -> bool {
        let separator = if cfg!(windows) { '\\' } else { '/' };
        let prefix = format!("{}{}", self.root_key, separator);
        key == self.root_key || key.starts_with(&prefix)
    }

    fn outside(&self, value: &str) -> cersei::tools::ToolResult {
        cersei::tools::ToolResult::error(format!(
            "path '{value}' is outside the workspace '{}'. \
             Ask the user to open that folder as the workspace, or use a path inside it.",
            self.root.display()
        ))
    }
}

/// File targets named by a unified diff or a `*** Update File:` patch.
pub(crate) fn patch_targets(patch: &str) -> Vec<String> {
    let mut targets = Vec::new();
    for line in patch.lines() {
        let value = line
            .strip_prefix("+++ ")
            .or_else(|| line.strip_prefix("*** Update File: "))
            .or_else(|| line.strip_prefix("*** Add File: "))
            .or_else(|| line.strip_prefix("*** Delete File: "));
        let Some(value) = value else { continue };
        let value = value.split('\t').next().unwrap_or(value).trim();
        let value = value.strip_prefix("b/").unwrap_or(value);
        if value.is_empty() || value == "/dev/null" {
            continue;
        }
        targets.push(value.to_string());
    }
    targets
}

pub(crate) fn normalize_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                if !out.pop() {
                    out.push(component.as_os_str());
                }
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Windows `canonicalize` returns `\\?\D:\...`; the workspace root does not.
/// Comparing the two forms rejects every real file, so remove the prefix.
pub(crate) fn strip_verbatim(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

pub(crate) fn path_key(path: &Path) -> String {
    if cfg!(windows) {
        path.to_string_lossy()
            .replace('/', "\\")
            .to_ascii_lowercase()
    } else {
        path.to_string_lossy().into_owned()
    }
}

/// Normalized key for one tool argument, resolved against the workspace root.
fn resolve_key(root: &Path, value: &str) -> String {
    let candidate = PathBuf::from(value);
    let absolute = if candidate.is_absolute() {
        candidate
    } else {
        root.join(candidate)
    };
    let resolved = if absolute.exists() {
        strip_verbatim(
            &std::fs::canonicalize(&absolute).unwrap_or_else(|_| normalize_path(&absolute)),
        )
    } else {
        normalize_path(&absolute)
    };
    path_key(&resolved)
}

#[async_trait]
impl Tool for WorkspaceGuard {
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

    async fn execute(
        &self,
        input: Value,
        ctx: &cersei::tools::ToolContext,
    ) -> cersei::tools::ToolResult {
        for key in self.keys {
            let Some(value) = input.get(*key).and_then(Value::as_str) else {
                continue;
            };
            if value.trim().is_empty() {
                continue;
            }

            if self.patch_body {
                for target in patch_targets(value) {
                    if !self.accepts(&resolve_key(&self.root, &target)) {
                        return self.outside(&target);
                    }
                }
                continue;
            }

            if !self.accepts(&resolve_key(&self.root, value)) {
                return self.outside(value);
            }
        }

        self.inner.execute(input, ctx).await
    }
}

/// Resolves a profile's `tools` into the concrete ids the runtime registers.
///
/// Handles the `["*"]` wildcard (`agents::working_tool_ids`) and the group ids
/// persisted by earlier builds (`shell`, `web`, `todo`, `subagents`).
fn expand_tool_ids(ids: &[String]) -> Vec<String> {
    if ids.iter().any(|id| id.trim() == crate::agents::ALL_TOOLS) {
        return crate::agents::working_tool_ids();
    }

    let mut out: Vec<String> = Vec::new();
    let push = |id: &str, out: &mut Vec<String>| {
        if !out.iter().any(|entry| entry == id) {
            out.push(id.to_string());
        }
    };
    for id in ids {
        match id.trim() {
            "shell" => {
                push("bash", &mut out);
                push("powershell", &mut out);
            }
            "web" => push("webFetch", &mut out),
            "todo" => push("todoWrite", &mut out),
            "subagents" => {
                for tool in [
                    "sendMessage",
                    "taskCreate",
                    "taskGet",
                    "taskUpdate",
                    "taskList",
                    "taskStop",
                    "taskOutput",
                ] {
                    push(tool, &mut out);
                }
            }
            other if !other.is_empty() => push(other, &mut out),
            _ => {}
        }
    }
    out
}

/// Interactive `AskUserQuestion`. The bundled tool only returns a placeholder
/// string; this version emits an event and blocks until the UI answers.
struct AskUserTool {
    sink: EventSink,
    pending: PendingAnswers,
}

static ASK_SEQ: AtomicU64 = AtomicU64::new(0);

/// Schema for `AskUserQuestion`.
///
/// Strict providers (OpenAI function schemas, Gemini declarations and AI-SDK
/// gateways) reject a function whose top level is `anyOf`/`oneOf`/`allOf`, so
/// the multi-question form is the only required shape. The legacy single
/// `question` form stays accepted by `parse_questions` at runtime, but the
/// schema itself must remain a plain object.
fn ask_user_schema() -> Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "question": {
                "type": "string",
                "description": "A single question (legacy form). Prefer `questions`."
            },
            "options": {
                "type": "array",
                "items": { "type": "string" },
                "description": "Short answers the user can pick from. Include 2-4 whenever plausible answers exist."
            },
            "questions": {
                "type": "array",
                "description": "One or more questions; the UI walks through them in order.",
                "items": {
                    "type": "object",
                    "properties": {
                        "question": { "type": "string" },
                        "header": { "type": "string", "description": "Short label for the question" },
                        "options": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Short answers the user can pick from. Include 2-4 whenever plausible answers exist; omit only for truly open-ended questions."
                        }
                    },
                    "required": ["question"]
                }
            }
        },
        "required": ["questions"]
    })
}

#[async_trait]
impl Tool for AskUserTool {
    fn name(&self) -> &str {
        "AskUserQuestion"
    }

    fn description(&self) -> &str {
        "Ask the user one or more questions and wait for the answers. Use only \
         when a decision cannot be inferred from the workspace. Group related \
         questions into one call instead of asking them one turn at a time."
    }

    fn permission_level(&self) -> PermissionLevel {
        PermissionLevel::None
    }

    fn input_schema(&self) -> Value {
        ask_user_schema()
    }

    async fn execute(&self, input: Value, _ctx: &ToolContext) -> ToolResult {
        // Providers occasionally serialise the arguments as a JSON string.
        let input = match input.as_str() {
            Some(raw) => serde_json::from_str(raw).unwrap_or(input),
            None => input,
        };

        let questions = parse_questions(&input);
        if questions.is_empty() {
            return ToolResult::error(
                "questions is required: send `questions: [{ \"question\": \"…\" }]`",
            );
        }

        let request_id = format!("ask-{}", ASK_SEQ.fetch_add(1, Ordering::SeqCst));
        let (tx, rx) = oneshot::channel();
        let inserted = match self.pending.lock() {
            Ok(mut pending) => {
                pending.insert(request_id.clone(), (self.sink.session_id.clone(), tx));
                true
            }
            Err(_) => false,
        };
        if !inserted {
            return ToolResult::error("question bridge unavailable");
        }
        let cleanup_id = request_id.clone();

        self.sink.emit(AgentWireEvent::QuestionAsked {
            request_id,
            questions,
        });

        match tokio::time::timeout(std::time::Duration::from_secs(600), rx).await {
            Ok(Ok(answer)) if answer.trim().is_empty() => ToolResult::success(
                "The user skipped the question. Continue with your best judgment.",
            ),
            Ok(Ok(answer)) => ToolResult::success(format!("User answered:\n{answer}")),
            Ok(Err(_)) => ToolResult::error("question was cancelled"),
            Err(_) => {
                if let Ok(mut pending) = self.pending.lock() {
                    pending.remove(&cleanup_id);
                }
                ToolResult::error("question timed out; continue with your best judgment")
            }
        }
    }
}

/// Accepts either the multi-question form (`questions: [...]`) or the legacy
/// single-question form (`question` + `options`).
fn parse_questions(input: &Value) -> Vec<WireQuestion> {
    let mut questions: Vec<WireQuestion> = Vec::new();
    if let Some(list) = input.get("questions").and_then(Value::as_array) {
        for entry in list.iter().take(8) {
            let question = entry
                .get("question")
                .or_else(|| entry.get("prompt"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_string();
            if question.is_empty() {
                continue;
            }
            let header = entry
                .get("header")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            questions.push(WireQuestion {
                question,
                header,
                options: question_options(entry.get("options")),
            });
        }
    }

    if questions.is_empty() {
        let question = input
            .get("question")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        if !question.is_empty() {
            questions.push(WireQuestion {
                question,
                header: None,
                options: question_options(input.get("options")),
            });
        }
    }

    questions
}

/// Normalises the `options` array. Accepts bare strings or `{label|text}`.
fn question_options(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(|entry| {
                    if let Some(text) = entry.as_str() {
                        Some(text.trim().to_string())
                    } else {
                        let record = entry.as_object()?;
                        record
                            .get("label")
                            .or_else(|| record.get("text"))
                            .and_then(Value::as_str)
                            .map(|text| text.trim().to_string())
                    }
                })
                .filter(|value| !value.is_empty())
                .take(8)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

fn build_tools(
    ids: &[String],
    workspace: Option<&std::path::Path>,
    skill_roots: &[String],
    disabled_skills: &[String],
    allowed_skills: &[String],
    all_skills: bool,
) -> Vec<Box<dyn Tool>> {
    // The wildcard and the group ids written by older builds are resolved here,
    // so a client that sends `["*"]` gets today's working set while a stored
    // profile stays explicit.
    let expanded = expand_tool_ids(ids);
    let ids = expanded.as_slice();
    use cersei::tools::{
        apply_patch::ApplyPatchTool,
        bash::BashTool,
        code_search::CodeSearchTool,
        config_tool::ConfigTool,
        cron::{CronCreateTool, CronDeleteTool, CronListTool},
        file_read::FileReadTool,
        file_write::FileWriteTool,
        glob_tool::GlobTool,
        grep_tool::GrepTool,
        lsp_tool::LspTool,
        multi_edit::MultiEditTool,
        notebook_edit::NotebookEditTool,
        plan_mode::{EnterPlanModeTool, ExitPlanModeTool},
        remote_trigger::RemoteTriggerTool,
        send_message::SendMessageTool,
        skill_tool::SkillTool,
        sleep::SleepTool,
        synthetic_output::SyntheticOutputTool,
        tasks::{
            TaskCreateTool, TaskGetTool, TaskListTool, TaskOutputTool, TaskStopTool, TaskUpdateTool,
        },
        todo_write::TodoWriteTool,
        tool_search::ToolSearchTool,
        web_fetch::WebFetchTool,
        worktree::{EnterWorktreeTool, ExitWorktreeTool},
    };

    let mut tools: Vec<Box<dyn Tool>> = Vec::new();
    let mut wants_tool_search = false;

    for id in ids {
        match id.as_str() {
            "read" => tools.push(Box::new(FileReadTool)),
            "write" => tools.push(Box::new(FileWriteTool)),
            "edit" => tools.push(Box::new(TolerantEditTool::new())),
            "multiEdit" => tools.push(Box::new(MultiEditTool)),
            "applyPatch" => tools.push(Box::new(ApplyPatchTool)),
            "glob" => tools.push(Box::new(GlobTool)),
            "grep" => tools.push(Box::new(GrepTool)),
            "codeSearch" => tools.push(Box::new(CodeSearchTool::new())),
            "notebookEdit" => tools.push(Box::new(NotebookEditTool)),
            // cersei's BashTool hardcodes `sh -c`, which does not exist on
            // Windows. Use PowerShell there so shell calls actually run.
            "bash" => {
                if cfg!(windows) {
                    tools.push(Box::new(PowerShellTool));
                } else {
                    tools.push(Box::new(BashTool));
                }
            }
            "powershell" => tools.push(Box::new(PowerShellTool)),
            "webFetch" => tools.push(Box::new(WebFetchTool)),
            "enterPlanMode" => tools.push(Box::new(EnterPlanModeTool)),
            "exitPlanMode" => tools.push(Box::new(ExitPlanModeTool)),
            "todoWrite" => tools.push(Box::new(TodoWriteTool)),
            "cronCreate" => tools.push(Box::new(CronCreateTool)),
            "cronList" => tools.push(Box::new(CronListTool)),
            "cronDelete" => tools.push(Box::new(CronDeleteTool)),
            "sleep" => tools.push(Box::new(SleepTool)),
            "remoteTrigger" => tools.push(Box::new(RemoteTriggerTool)),
            "sendMessage" => tools.push(Box::new(SendMessageTool)),
            "taskCreate" => tools.push(Box::new(TaskCreateTool)),
            "taskGet" => tools.push(Box::new(TaskGetTool)),
            "taskUpdate" => tools.push(Box::new(TaskUpdateTool)),
            "taskList" => tools.push(Box::new(TaskListTool)),
            "taskStop" => tools.push(Box::new(TaskStopTool)),
            "taskOutput" => tools.push(Box::new(TaskOutputTool)),
            "enterWorktree" => tools.push(Box::new(EnterWorktreeTool)),
            "exitWorktree" => tools.push(Box::new(ExitWorktreeTool)),
            "syntheticOutput" => tools.push(Box::new(SyntheticOutputTool)),
            "config" => tools.push(Box::new(ConfigTool)),
            "lsp" => tools.push(Box::new(LspTool::new(
                workspace.unwrap_or_else(|| std::path::Path::new(".")),
            ))),
            // Registered after the loop so it can index the selected tools.
            "toolSearch" => wants_tool_search = true,
            "skill" => {
                let mut skill = SkillTool::new();
                if let Some(workspace) = workspace {
                    skill = skill.with_project_root(workspace);
                }
                let extra: Vec<std::path::PathBuf> = skill_roots
                    .iter()
                    .map(|root| root.trim())
                    .filter(|root| !root.is_empty())
                    .map(crate::skills::expand_home)
                    .collect();
                skill = skill.with_extra_paths(extra);
                tools.push(Box::new(SkillBridge {
                    inner: skill,
                    disabled: disabled_skills.to_vec(),
                    allowed: allowed_skills.to_vec(),
                    allow_all: all_skills,
                }));
            }
            // Group ids written by older builds; kept so saved settings still work.
            "shell" => {
                if cfg!(windows) {
                    tools.push(Box::new(PowerShellTool));
                } else {
                    tools.push(Box::new(BashTool));
                    tools.push(Box::new(PowerShellTool));
                }
            }
            "web" => {
                tools.push(Box::new(WebFetchTool));
            }
            "todo" => tools.push(Box::new(TodoWriteTool)),
            "subagents" => {
                tools.push(Box::new(SendMessageTool));
                tools.push(Box::new(TaskCreateTool));
                tools.push(Box::new(TaskGetTool));
                tools.push(Box::new(TaskUpdateTool));
                tools.push(Box::new(TaskListTool));
                tools.push(Box::new(TaskStopTool));
                tools.push(Box::new(TaskOutputTool));
            }
            // `memory` never existed in cersei 0.2.6, and unknown ids are ignored.
            _ => {}
        }
    }

    // A tool listed twice would be announced to the model twice.
    let mut seen = std::collections::HashSet::new();
    tools.retain(|tool| seen.insert(tool.name().to_string()));

    if let Some(root) = workspace {
        tools = tools
            .into_iter()
            .map(|tool| {
                let name = tool.name().to_string();
                match name.as_str() {
                    // Reads and writes share one boundary: the model must not be
                    // able to edit `C:\Users\...` just because the write tools
                    // accept any absolute path.
                    "Read" | "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => {
                        Box::new(WorkspaceGuard::new(tool, root, &["file_path"])) as Box<dyn Tool>
                    }
                    "ApplyPatch" => Box::new(WorkspaceGuard::for_patch(tool, root)),
                    "Glob" | "Grep" | "CodeSearch" => {
                        Box::new(WorkspaceGuard::new(tool, root, &["path"]))
                    }
                    _ => tool,
                }
            })
            .collect();
    }

    if wants_tool_search {
        tools.push(Box::new(ToolSearchTool::new(&tools)));
    }

    tools
}

/// cersei's `SkillTool` with the user's per-skill enable/disable choices applied.
///
/// cersei discovers skills itself, so the bridge only has to hide disabled
/// entries from the listing and refuse to run them when asked directly. The
/// per-agent `allowed` list narrows that further (empty means no restriction).
struct SkillBridge {
    inner: cersei::tools::skill_tool::SkillTool,
    disabled: Vec<String>,
    allowed: Vec<String>,
    /// When false, an empty `allowed` list means "no skills", not "all skills".
    allow_all: bool,
}

impl SkillBridge {
    fn blocked(&self, name: &str) -> bool {
        if self.disabled.iter().any(|skill| skill == name) {
            return true;
        }
        if self.allow_all {
            return false;
        }
        !self.allowed.iter().any(|skill| skill == name)
    }
}

#[async_trait]
impl Tool for SkillBridge {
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

    async fn execute(
        &self,
        input: Value,
        ctx: &cersei::tools::ToolContext,
    ) -> cersei::tools::ToolResult {
        let name = input
            .get("skill")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();

        if self.blocked(&name) {
            return cersei::tools::ToolResult::error(format!(
                "Skill '{name}' is not available to this agent."
            ));
        }

        let result = self.inner.execute(input, ctx).await;

        if name != "list" || (self.disabled.is_empty() && self.allowed.is_empty()) {
            return result;
        }

        // Each entry is `  <name><hint> — <description>`; drop the blocked ones.
        let filtered: Vec<&str> = result
            .content
            .lines()
            .filter(|line| {
                let trimmed = line.trim_start();
                let matches = |skill: &String| {
                    trimmed
                        .strip_prefix(skill.as_str())
                        .is_some_and(|rest| rest.starts_with(' ') || rest.starts_with('—'))
                };
                let disabled = self.disabled.iter().any(matches);
                let allowed = self.allow_all || self.allowed.iter().any(matches);
                !(disabled || !allowed)
            })
            .collect();

        cersei::tools::ToolResult {
            content: filtered.join("\n"),
            ..result
        }
    }
}

/// Wraps one tool exposed by an MCP server so cersei can call it like a
/// built-in. The client is shared per server and connected on first use, so a
/// slow or broken server cannot delay the first model request.
struct McpTool {
    server: String,
    tool: String,
    name: String,
    description: String,
    schema: Value,
    config: McpServerConfig,
    client: Arc<tokio::sync::Mutex<Option<McpClient>>>,
    /// Server-declared or name-derived permission. Search/fetch tools are
    /// read-only, so a `read-only` agent can use them without an approval.
    permission: cersei::tools::PermissionLevel,
}

#[async_trait]
impl Tool for McpTool {
    fn name(&self) -> &str {
        &self.name
    }

    fn description(&self) -> &str {
        &self.description
    }

    fn input_schema(&self) -> Value {
        self.schema.clone()
    }

    fn permission_level(&self) -> cersei::tools::PermissionLevel {
        self.permission
    }

    fn category(&self) -> cersei::tools::ToolCategory {
        cersei::tools::ToolCategory::Custom
    }

    async fn execute(
        &self,
        input: Value,
        _ctx: &cersei::tools::ToolContext,
    ) -> cersei::tools::ToolResult {
        let mut guard = self.client.lock().await;

        if guard.is_none() {
            match tokio::time::timeout(
                // A cold `npx -y mcp-remote` connect can take ~20s, and the
                // first call may pay for the bridge install too.
                std::time::Duration::from_secs(60),
                McpClient::connect(self.config.clone()),
            )
            .await
            {
                Ok(Ok(client)) => *guard = Some(client),
                Ok(Err(error)) => {
                    return cersei::tools::ToolResult::error(format!(
                        "MCP server '{}' is unavailable: {error}",
                        self.server
                    ));
                }
                Err(_) => {
                    return cersei::tools::ToolResult::error(format!(
                        "MCP server '{}' timed out while connecting",
                        self.server
                    ));
                }
            }
        }

        let Some(client) = guard.as_mut() else {
            return cersei::tools::ToolResult::error("MCP client was not initialized");
        };

        // Bounded call: a hung server must not hold the turn (and the shared
        // client lock) forever. The guard drops with the timeout, freeing
        // the server slot for the next call.
        match tokio::time::timeout(
            std::time::Duration::from_secs(300),
            client.call_tool(&self.tool, Some(input)),
        )
        .await
        {
            Ok(Ok(text)) => cersei::tools::ToolResult::success(text),
            Ok(Err(error)) => cersei::tools::ToolResult::error(format!(
                "MCP tool '{}' failed: {error}",
                self.tool
            )),
            Err(_) => cersei::tools::ToolResult::error(format!(
                "MCP tool '{}' timed out after 300s",
                self.tool
            )),
        }
    }
}

/// Shortens a server-supplied description to the part the model needs.
///
/// Every tool schema is sent on every request. Some servers ship marketing
/// copy (`send_feedback` is 1263 characters, `web_decisions` 1046), which
/// competes with the instructions for a small model's attention.
fn clamp_tool_description(text: &str) -> String {
    const LIMIT: usize = 300;
    let text = text.trim();
    if text.chars().count() <= LIMIT {
        return text.to_string();
    }
    let cut: String = text.chars().take(LIMIT).collect();
    let boundary = cut
        .rfind(". ")
        .or_else(|| cut.rfind('\n'))
        .unwrap_or(cut.len());
    let head = cut[..boundary].trim_end_matches(['.', ' ', '\n']);
    format!("{head}…")
}

/// Model-facing prefix for a server's tools (`my-server` → `my_server`).
fn mcp_tool_prefix(name: &str) -> String {
    name.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

/// Registers the tools of every enabled stdio server.
///
/// A warm start reads the cached definitions from disk, so no server is spawned
/// before the first model request. On a cold start the servers connect
/// concurrently with a short grace window; slower ones finish in the background,
/// write the cache, and their tools appear on the next message.
async fn build_mcp_tools(
    app: &tauri::AppHandle,
    servers: &[crate::mcp::McpServerInput],
    sink: &EventSink,
) -> Vec<Box<dyn Tool>> {
    let mut tools: Vec<Box<dyn Tool>> = Vec::new();
    let cache = crate::mcp::read_cache(app);
    let mut cold: Vec<(String, McpServerConfig, String)> = Vec::new();

    for server in servers {
        let name = server.name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let Some(config) = crate::mcp::mcp_config(server) else {
            continue;
        };
        let fingerprint = crate::mcp::fingerprint(server);

        if let Some(cached) = cache
            .servers
            .get(&name)
            .filter(|entry| entry.fingerprint == fingerprint)
        {
            let prefix = mcp_tool_prefix(&name);
            let shared = Arc::new(tokio::sync::Mutex::new(None));
            for definition in &cached.tools {
                tools.push(Box::new(McpTool {
                    server: name.clone(),
                    tool: definition.name.clone(),
                    name: format!("{prefix}__{}", definition.name),
                    description: clamp_tool_description(&definition.description),
                    schema: definition.schema.clone(),
                    permission: crate::mcp::tool_permission(
                        &definition.name,
                        definition.annotations.as_ref(),
                    ),
                    config: config.clone(),
                    client: Arc::clone(&shared),
                }));
            }
            continue;
        }

        cold.push((name, config, fingerprint));
    }

    // A cold `npx -y mcp-remote` connect takes ~20s, so the group gets a short
    // grace window while the model is already starting. Anything slower keeps
    // running in the background, writes the cache, and appears next message.
    let mut handles = Vec::new();
    for (name, config, fingerprint) in cold {
        let app = app.clone();
        let sink = sink.clone();
        handles.push(tokio::spawn(async move {
            let outcome = tokio::time::timeout(
                // The first `npx -y mcp-remote …` run may also install the bridge.
                std::time::Duration::from_secs(70),
                McpClient::connect(config.clone()),
            )
            .await;

            match outcome {
                Ok(Ok(client)) => {
                    let shared = Arc::new(tokio::sync::Mutex::new(Some(client)));
                    let definitions = shared
                        .lock()
                        .await
                        .as_ref()
                        .map(|client| client.tools.clone())
                        .unwrap_or_default();

                    let cached = definitions
                        .iter()
                        .map(|definition| crate::mcp::CachedTool {
                            name: definition.name.clone(),
                            description: definition.description.clone().unwrap_or_default(),
                            schema: definition.input_schema.clone(),
                            annotations: definition.annotations.clone(),
                        })
                        .collect::<Vec<_>>();
                    crate::mcp::store_cached_server(&app, &name, &fingerprint, cached);

                    sink.emit(AgentWireEvent::Status {
                        message: format!("mcp:{name}: ready ({} tools)", definitions.len()),
                    });

                    let definitions = definitions
                        .into_iter()
                        .map(|definition| {
                            (
                                definition.name,
                                definition.description.unwrap_or_default(),
                                definition.input_schema,
                                definition.annotations,
                            )
                        })
                        .collect::<Vec<_>>();
                    Some((name, config, definitions, shared))
                }
                Ok(Err(error)) => {
                    sink.emit(AgentWireEvent::Status {
                        message: format!("mcp:{name}: {error}"),
                    });
                    None
                }
                Err(_) => {
                    sink.emit(AgentWireEvent::Status {
                        message: format!("mcp:{name}: timed out after 70s"),
                    });
                    None
                }
            }
        }));
    }

    let ready = tokio::time::timeout(std::time::Duration::from_secs(25), async {
        let mut ready = Vec::new();
        for handle in handles {
            if let Ok(Some(value)) = handle.await {
                ready.push(value);
            }
        }
        ready
    })
    .await;

    match ready {
        Ok(ready) => {
            for (name, config, definitions, shared) in ready {
                let prefix = mcp_tool_prefix(&name);
                for (tool, description, schema, annotations) in definitions {
                    tools.push(Box::new(McpTool {
                        server: name.clone(),
                        tool: tool.clone(),
                        name: format!("{prefix}__{tool}"),
                        description: clamp_tool_description(&description),
                        schema,
                        permission: crate::mcp::tool_permission(&tool, annotations.as_ref()),
                        config: config.clone(),
                        client: Arc::clone(&shared),
                    }));
                }
            }
        }
        Err(_) => {
            sink.emit(AgentWireEvent::Status {
                message: "mcp: servers are still starting; their tools appear on the next message"
                    .into(),
            });
        }
    }

    tools
}

struct BridgePolicy {
    sink: EventSink,
    pending: PendingDecisions,
    /// Tool names the user approved for the rest of this agent's lifetime.
    allowed: Arc<Mutex<HashSet<String>>>,
}
#[async_trait]
impl PermissionPolicy for BridgePolicy {
    async fn check(&self, request: &PermissionRequest) -> PermissionDecision {
        // Reads steal no user work and are the bulk of parallel tool calls.
        // Auto-approving them also keeps several tool calls from queueing
        // approval cards at once. Writes, shell, and MCP still ask.
        match request.permission_level {
            cersei::tools::PermissionLevel::None | cersei::tools::PermissionLevel::ReadOnly => {
                return PermissionDecision::Allow;
            }
            cersei::tools::PermissionLevel::Forbidden => {
                return PermissionDecision::Deny(format!(
                    "tool '{}' is forbidden",
                    request.tool_name
                ));
            }
            _ => {}
        }

        if let Ok(allowed) = self.allowed.lock()
            && allowed.contains(&request.tool_name)
        {
            return PermissionDecision::Allow;
        }

        let (tx, rx) = oneshot::channel();
        let inserted = match self.pending.lock() {
            Ok(mut pending) => {
                pending.insert(request.id.clone(), (self.sink.session_id.clone(), tx));
                true
            }
            Err(_) => false,
        };
        if !inserted {
            // Without a registered waiter nothing can ever answer this
            // request; fail closed now instead of hanging the turn forever.
            return PermissionDecision::Deny("permission bridge unavailable".into());
        }

        // The UI shows the tool row as "waiting" before the approval card, so a
        // slow approval does not look like a stuck command.
        self.sink.emit(AgentWireEvent::ToolPermission {
            id: request.id.clone(),
            name: request.tool_name.clone(),
            level: permission_label(request.permission_level).into(),
        });

        self.sink.emit(AgentWireEvent::PermissionRequired {
            request_id: request.id.clone(),
            tool_name: request.tool_name.clone(),
            tool_input: request.tool_input.clone(),
            description: request.description.clone(),
            level: permission_label(request.permission_level).into(),
        });

        // A lost webview (reload, crash) must not hold the turn hostage:
        // time out, unregister, and deny so the model can continue safely.
        let decision = match tokio::time::timeout(std::time::Duration::from_secs(600), rx).await {
            Ok(Ok(decision)) => decision,
            Ok(Err(_)) => PermissionDecision::Deny("permission request cancelled".into()),
            Err(_) => {
                if let Ok(mut pending) = self.pending.lock() {
                    pending.remove(&request.id);
                }
                PermissionDecision::Deny("permission request timed out".into())
            }
        };

        if matches!(decision, PermissionDecision::AllowForSession)
            && let Ok(mut allowed) = self.allowed.lock()
        {
            allowed.insert(request.tool_name.clone());
        }

        decision
    }
}

/// A stable, non-reversible fingerprint of a secret.
///
/// The session signature decides whether a running agent can be reused, and it
/// lives for the whole conversation. Hashing keeps the key out of that string
/// while still catching a key change.
fn secret_fingerprint(value: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

fn permission_label(level: cersei::tools::PermissionLevel) -> &'static str {
    use cersei::tools::PermissionLevel;
    match level {
        PermissionLevel::None => "none",
        PermissionLevel::ReadOnly => "read-only",
        PermissionLevel::Write => "write",
        PermissionLevel::Execute => "execute",
        PermissionLevel::Dangerous => "dangerous",
        PermissionLevel::Forbidden => "forbidden",
    }
}

fn build_policy(
    name: &str,
    sink: &EventSink,
    pending: PendingDecisions,
    allowed: Arc<Mutex<HashSet<String>>>,
) -> Arc<dyn PermissionPolicy> {
    match name {
        "allow-all" => Arc::new(AllowAll),
        "deny-all" => Arc::new(DenyAll),
        "read-only" => Arc::new(AllowReadOnly),
        _ => Arc::new(BridgePolicy {
            sink: sink.clone(),
            pending,
            allowed,
        }),
    }
}

/* ------------------------------------------------------------------ */
/* Event mapping                                                       */
/* ------------------------------------------------------------------ */

fn stop_reason_label(reason: &StopReason) -> String {
    match reason {
        StopReason::EndTurn => "end_turn",
        StopReason::MaxTokens => "max_tokens",
        StopReason::ToolUse => "tool_use",
        StopReason::StopSequence => "stop_sequence",
        StopReason::ContentFilter => "content_filter",
    }
    .into()
}

fn warning_label(state: WarningState) -> &'static str {
    match state {
        WarningState::Normal => "normal",
        WarningState::Warning => "warning",
        WarningState::Critical => "critical",
    }
}

fn compact_label(reason: CompactReason) -> &'static str {
    match reason {
        CompactReason::ThresholdExceeded => "threshold",
        CompactReason::ManualTrigger => "manual",
        CompactReason::ContextOverflow => "overflow",
    }
}

/// Tool results crossed IPC in full even though the UI only renders a short
/// preview, so a large `Read` or shell dump was serialized twice (live event
/// plus localStorage snapshot). Keep the head and the tail: the start carries
/// the content, the end carries the error or exit line.
fn clip_tool_result(result: String) -> String {
    const LIMIT: usize = 20_000;
    if result.len() <= LIMIT {
        return result;
    }
    let head_end = floor_char_boundary(&result, LIMIT * 4 / 5);
    let tail_start = floor_char_boundary(&result, result.len() - LIMIT / 5);
    let omitted = tail_start.saturating_sub(head_end);
    format!(
        "{}\n… [{omitted} bytes omitted] …\n{}",
        &result[..head_end],
        &result[tail_start..]
    )
}

fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    if index >= text.len() {
        return text.len();
    }
    while index > 0 && !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

/// Returns `None` for events the UI does not need (fine-grained model
/// lifecycle noise).
fn map_event(event: AgentEvent) -> Option<AgentWireEvent> {
    Some(match event {
        AgentEvent::TextDelta(delta) => AgentWireEvent::TextDelta { delta },
        AgentEvent::ThinkingDelta(delta) => AgentWireEvent::ThinkingDelta { delta },
        AgentEvent::ToolStart { name, id, input } => AgentWireEvent::ToolStart { id, name, input },
        AgentEvent::ToolEnd {
            name,
            id,
            result,
            is_error,
            duration,
            compression,
            metadata,
        } => AgentWireEvent::ToolEnd {
            id,
            name,
            result: clip_tool_result(result),
            is_error,
            duration_ms: duration.as_millis() as u64,
            metadata,
            compression: compression.map(|stats| {
                serde_json::json!({
                    "beforeBytes": stats.before_bytes,
                    "afterBytes": stats.after_bytes,
                    "beforeLines": stats.before_lines,
                    "afterLines": stats.after_lines,
                    "savingsPct": stats.savings_pct,
                })
            }),
        },
        AgentEvent::ToolPermissionCheck { name, id, level } => AgentWireEvent::ToolPermission {
            id,
            name,
            level: permission_label(level).into(),
        },
        AgentEvent::PermissionRequired(request) => AgentWireEvent::PermissionRequired {
            request_id: request.id,
            tool_name: request.tool_name,
            tool_input: request.tool_input,
            description: request.description,
            level: permission_label(request.permission_level).into(),
        },
        AgentEvent::TurnStart { turn } => AgentWireEvent::TurnStart { turn },
        AgentEvent::TurnComplete {
            turn,
            stop_reason,
            usage,
        } => AgentWireEvent::TurnComplete {
            turn,
            stop_reason: stop_reason_label(&stop_reason),
            usage: UsageWire::from(&usage),
        },
        AgentEvent::ModelRequestStart {
            turn,
            message_count,
            token_estimate,
        } => AgentWireEvent::ModelRequest {
            turn,
            message_count,
            token_estimate,
        },
        AgentEvent::ModelResponseStart { turn, model } => {
            AgentWireEvent::ModelResponse { turn, model }
        }
        AgentEvent::TokenWarning { pct_used, state } => AgentWireEvent::TokenWarning {
            pct_used,
            state: warning_label(state).into(),
        },
        AgentEvent::CompactStart {
            reason,
            messages_before,
        } => AgentWireEvent::CompactStart {
            reason: compact_label(reason).into(),
            messages_before,
        },
        AgentEvent::CompactEnd {
            messages_after,
            tokens_freed,
        } => AgentWireEvent::CompactEnd {
            messages_after,
            tokens_freed,
        },
        AgentEvent::SessionLoaded {
            session_id,
            message_count,
        } => AgentWireEvent::SessionLoaded {
            id: session_id,
            message_count,
        },
        AgentEvent::SessionSaved { session_id } => AgentWireEvent::SessionSaved { id: session_id },
        AgentEvent::CostUpdate {
            turn_cost,
            cumulative_cost,
            input_tokens,
            output_tokens,
        } => AgentWireEvent::CostUpdate {
            turn_cost,
            cumulative_cost,
            input_tokens,
            output_tokens,
        },
        AgentEvent::SubAgentSpawned { agent_id, prompt } => {
            AgentWireEvent::SubAgentSpawned { agent_id, prompt }
        }
        AgentEvent::SubAgentComplete { agent_id, result } => AgentWireEvent::SubAgentComplete {
            agent_id,
            text: result.text().to_string(),
            turns: result.turns,
        },
        AgentEvent::HookFired { event, hook_name } => AgentWireEvent::HookFired {
            event: format!("{event:?}"),
            hook: hook_name,
        },
        AgentEvent::HookBlocked {
            event,
            hook_name,
            reason,
        } => AgentWireEvent::HookBlocked {
            event: format!("{event:?}"),
            hook: hook_name,
            reason,
        },
        AgentEvent::Status(message) => AgentWireEvent::Status { message },
        AgentEvent::Error(message) => AgentWireEvent::Error { message },
        AgentEvent::Complete(output) => AgentWireEvent::Complete {
            text: output.text().to_string(),
            turns: output.turns,
            stop_reason: stop_reason_label(&output.stop_reason),
            usage: UsageWire::from(&output.usage),
            tool_calls: output.tool_calls.len() as u32,
        },
    })
}

/* ------------------------------------------------------------------ */
/* Transcript persistence                                              */
/* ------------------------------------------------------------------ */

/// One JSON object per line: a metadata header, then every cersei message.
/// A half-written file is ignored line by line instead of losing the session.
/// Reads a stored transcript. A missing file is a legitimately new session
/// (`Ok` empty); any other IO error or a corrupt line is an `Err` so callers
/// never mistake damage for emptiness and overwrite the file.
fn read_session(path: &Path) -> Result<Vec<Message>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Vec::new());
        }
        Err(error) => {
            return Err(format!(
                "could not read transcript {}: {error}",
                path.display()
            ));
        }
    };
    let mut messages = Vec::new();
    for line in text.lines().skip(1) {
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<Message>(line) {
            Ok(message) => messages.push(message),
            Err(error) => {
                return Err(format!(
                    "corrupt transcript line in {}: {error}",
                    path.display()
                ));
            }
        }
    }
    Ok(messages)
}

/// Removes the last user prompt and its answer from a stored transcript.
///
/// Used when a pane is reloaded and the live agent is gone, so a retry or a
/// regenerate does not restore the duplicated prompt on the next start. The
/// metadata header (provider, model, title) is copied unchanged.
fn trim_last_turn(path: &Path) -> usize {
    let Ok(text) = std::fs::read_to_string(path) else {
        return 0;
    };
    let mut lines = text.lines();
    let Some(header) = lines.next() else {
        return 0;
    };
    let raw: Vec<&str> = lines.filter(|line| !line.trim().is_empty()).collect();
    let parsed: Vec<Message> = raw
        .iter()
        .filter_map(|line| serde_json::from_str::<Message>(line).ok())
        .collect();
    // A line that no longer parses means the file is damaged; leave it alone
    // rather than dropping a message the model may still need.
    if parsed.len() != raw.len() {
        return 0;
    }
    let Some(start) = cersei_agent::last_prompt_index(&parsed) else {
        return 0;
    };
    let removed = raw.len() - start;

    let mut out = String::new();
    out.push_str(header);
    out.push('\n');
    for line in &raw[..start] {
        out.push_str(line);
        out.push('\n');
    }

    let temp = path.with_extension("jsonl.tmp");
    if std::fs::write(&temp, out).is_err() || std::fs::rename(&temp, path).is_err() {
        return 0;
    }
    removed
}

fn write_session(
    path: &Path,
    provider: &str,
    model: &str,
    messages: &[Message],
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("could not create {}: {error}", parent.display()))?;
    }

    let updated = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);

    // A title set through `sessions_rename` lives in the header, which every
    // turn rewrites; read it back so the rename survives the next message.
    let title = std::fs::read_to_string(path)
        .ok()
        .and_then(|text| text.lines().next().map(str::to_string))
        .and_then(|line| serde_json::from_str::<serde_json::Value>(&line).ok())
        .and_then(|meta| {
            meta.get("title")
                .and_then(|value| value.as_str())
                .map(str::to_string)
        });

    let mut header = serde_json::json!({
        "kind": "meta",
        "provider": provider,
        "model": model,
        "updatedAt": updated,
    });
    if let Some(title) = title {
        header["title"] = serde_json::Value::String(title);
    }

    let mut out = String::new();
    out.push_str(&header.to_string());
    out.push('\n');

    for message in messages {
        // A message that will not serialize is a hard failure: writing the
        // file without it would silently drop part of the conversation.
        let line = serde_json::to_string(message)
            .map_err(|error| format!("could not serialize transcript: {error}"))?;
        out.push_str(&line);
        out.push('\n');
    }

    // Write-then-rename keeps the previous transcript if this process dies.
    let temp = path.with_extension("jsonl.tmp");
    std::fs::write(&temp, out).map_err(|error| format!("could not write {error}"))?;
    std::fs::rename(&temp, path).map_err(|error| format!("could not replace transcript: {error}"))
}

#[tauri::command]
pub async fn agent_start(
    app: AppHandle,
    state: State<'_, AgentRuntime>,
    request: AgentStartRequest,
) -> Result<AgentSessionInfo, String> {
    let session_id = request
        .session_id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| {
            format!(
                "agent-{}-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|duration| duration.as_millis())
                    .unwrap_or(0),
                std::process::id()
            )
        });

    // Reserve this session before any await (the build below can wait ~25s on
    // cold MCP connects). Without it, two overlapping starts both pass the
    // running check further down and spawn competing runs that clobber each
    // other's handles and transcript writes. The guard releases on every
    // return path, including build failures.
    let _reservation = {
        let mut starting = state
            .starting
            .lock()
            .map_err(|_| "runtime lock poisoned".to_string())?;
        if !starting.insert(session_id.clone()) {
            return Err("a turn is already running in this session".into());
        }
        StartReservation {
            starting: Arc::clone(&state.starting),
            session_id: session_id.clone(),
        }
    };

    // The MCP store is read from disk, so `request.config` does not see a server
    // the agent added mid-conversation. Fold the store into the reuse signature
    // so the next turn rebuilds and registers the new server's tools.
    let mcp_signature = {
        let mut parts: Vec<String> = crate::mcp::load_enabled_servers(&app)
            .iter()
            .map(|server| format!("{}#{}", server.name, crate::mcp::fingerprint(server)))
            .collect();
        parts.sort();
        parts.join("\u{1e}")
    };

    let signature = format!(
        "{}|{}|{}|{}|{}|{:?}|{}|{}|{}",
        request.provider.kind,
        request.provider.model,
        request.provider.base_url.trim().trim_end_matches('/'),
        secret_fingerprint(request.provider.api_key.trim()),
        request.workspace_path.as_deref().unwrap_or_default(),
        request.config,
        mcp_signature,
        crate::mcp::cache_stamp(&app),
        secret_fingerprint(
            &request
                .provider
                .headers
                .iter()
                .map(|header| format!("{}:{}", header.name, header.value))
                .collect::<Vec<_>>()
                .join("\u{1e}")
        )
    );

    // Snapshot an existing session before building anything: a second turn may
    // not overlap an active one, and a settings change rebuilds the agent.
    let existing = state.sessions.lock().ok().and_then(|sessions| {
        sessions.get(&session_id).map(|handle| ExistingSession {
            provider: handle.provider.clone(),
            model: handle.model.clone(),
            signature: handle.signature.clone(),
            seq: Arc::clone(&handle.seq),
            agent: Arc::clone(&handle.agent),
            running: Arc::clone(&handle.running),
            cancelled: Arc::clone(&handle.cancelled),
            queue: Arc::clone(&handle.queue),
            discard: Arc::clone(&handle.discard),
            persist: Arc::clone(&handle.persist),
        })
    });

    if let Some(found) = &existing
        && found.running.load(Ordering::SeqCst)
    {
        return Err("a turn is already running in this session".into());
    }

    // Continue an idle conversation when the tab and its settings are reused.
    let reusable = existing
        .clone()
        .filter(|found| found.signature == signature && !found.cancelled.load(Ordering::SeqCst));
    let rebuilding = reusable.is_none();

    // Switching tools or limits rebuilds the agent; carrying the transcript over
    // keeps the conversation intact instead of silently forgetting it.
    let store_path = state.store_path(&session_id);
    let mut restored_messages = 0usize;
    let mut previous_messages = existing
        .as_ref()
        .filter(|found| !found.cancelled.load(Ordering::SeqCst))
        .map(|found| found.agent.messages())
        .unwrap_or_default();

    // A fresh process (webview reload or app restart) has no live session; the
    // JSONL transcript written after the previous turn restores the context.
    // A transcript that exists but cannot be read must never be overwritten
    // by this run's final write, so persistence is disabled for it entirely.
    let mut persist_path = store_path.clone();
    if previous_messages.is_empty()
        && let Some(path) = store_path.as_deref()
    {
        match read_session(path) {
            Ok(loaded) => {
                restored_messages = loaded.len();
                previous_messages = loaded;
            }
            Err(error) => {
                eprintln!("transcript restore skipped: {error}");
                persist_path = None;
            }
        }
    }

    let seq = reusable
        .as_ref()
        .map(|found| Arc::clone(&found.seq))
        .unwrap_or_else(|| Arc::new(AtomicU64::new(0)));
    let sink = EventSink::new(&app, &session_id, Arc::clone(&seq));

    let (agent, provider_name, model_name, running, cancelled, queue, discard, persist, reused) =
        match reusable {
            Some(found) => (
                found.agent,
                found.provider,
                found.model,
                found.running,
                found.cancelled,
                found.queue,
                found.discard,
                found.persist,
                true,
            ),
            None => {
                let config = &request.config;
                let provider = build_provider(&request.provider)?;
                let model_id = agent_model(&request.provider.kind, &request.provider.model);

                let workspace = request
                    .workspace_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|path| !path.is_empty())
                    .map(std::path::Path::new);

                let policy = build_policy(
                    &config.permission_policy,
                    &sink,
                    Arc::clone(&state.pending),
                    state.allowed_for(&session_id),
                );

                // Bundled cersei docs are discovered like any other skill, so the
                // prompt never carries them. The Skill tool loads one on demand.
                let mut skill_roots = config.skill_roots.clone();
                // The settings list also scans `<workspace>/skills`; give the
                // runtime the same root so a skill shown there is loadable.
                if let Some(root) = workspace {
                    let custom = root.join("skills").display().to_string();
                    if !skill_roots.iter().any(|entry| entry == &custom) {
                        skill_roots.push(custom);
                    }
                }
                if let Ok(root) = crate::skills::builtin_skills_root(&app) {
                    let root = root.display().to_string();
                    if !skill_roots.iter().any(|entry| entry == &root) {
                        skill_roots.push(root);
                    }
                }

                let tool_ids = expand_tool_ids(&config.tools);
                let mut tools = build_tools(
                    &tool_ids,
                    workspace,
                    &skill_roots,
                    &config.disabled_skills,
                    &config.allowed_skills,
                    config.skills_mode != crate::agents::SCOPE_SELECTED,
                );
                // Checkpoint/plan wrapping happens further down, around the
                // complete registry (built-ins, app tools and MCP tools), so
                // nothing mutating escapes either gate.
                if tool_ids.iter().any(|tool| tool == "proposeProfile") {
                    tools.push(Box::new(crate::agents::ProposeProfileTool::new(
                        app.clone(),
                        sink.clone(),
                    )));
                }
                if tool_ids.iter().any(|tool| tool == "mcpAuthor") {
                    tools.push(Box::new(crate::mcp::McpAddServerTool::new(app.clone())));
                    tools.push(Box::new(crate::mcp::McpListServersTool::new(app.clone())));
                    tools.push(Box::new(crate::mcp::McpRemoveServerTool::new(app.clone())));
                    tools.push(Box::new(crate::mcp::McpTestServerTool::new(app.clone())));
                }
                if tool_ids.iter().any(|tool| tool == "askUser") {
                    tools.push(Box::new(AskUserTool {
                        sink: sink.clone(),
                        pending: Arc::clone(&state.answers),
                    }));
                }

                // The Rust store is authoritative. On first run it does not exist
                // yet, so adopt the frontend list once; after that, removing a
                // server anywhere stays removed.
                let mut mcp_servers = crate::mcp::load_enabled_servers(&app);
                if !crate::mcp::store_exists(&app) {
                    for server in &config.mcp_servers {
                        let _ = crate::mcp::upsert_server(&app, server.to_record());
                    }
                    mcp_servers = crate::mcp::load_enabled_servers(&app);
                }
                // `"selected"` means exactly the listed servers; an empty list is a
                // deliberate "no MCP" rather than "every server".
                if config.mcp_mode == crate::agents::SCOPE_SELECTED {
                    mcp_servers.retain(|server| {
                        config
                            .allowed_mcp_servers
                            .iter()
                            .any(|name| name == &server.name)
                    });
                }
                let tools_before_mcp = tools.len();
                tools.extend(build_mcp_tools(&app, &mcp_servers, &sink).await);
                // Servers can be enabled but unreachable; the prompt should only
                // mention MCP when a tool actually made it into the registry.
                let has_mcp = tools.len() > tools_before_mcp;

                // Help ids written by older builds resolve to the tool they enable,
                // so the prompt lists a tool only when it is actually registered.
                let prompt_tools = tool_ids.clone();

                // Wrap last, around the complete registry: checkpoints
                // snapshot before any mutating tool runs, and the plan guard
                // sits outermost so a blocked write never even takes one.
                if let Some(root) = workspace {
                    tools = crate::checkpoints::wrap(tools, &session_id, root);
                }
                tools = crate::plan::wrap(tools, &session_id);

                // One shared operating contract for every agent, then the profile's
                // role text, then the live environment. `cersei-agent` sends this
                // string verbatim, so nothing else contributes instructions.
                // Memory recall is graph-first and falls back to the flat files.
                // Nothing is written here: the completed turn is recorded once the
                // model returns, so a failed run leaves no half-memory behind.
                let memory_notes = {
                    let backend = config.memory_backend.as_ref();
                    let kind = crate::memory::MemoryKind::parse(
                        backend.map(|value| value.kind.as_str()).unwrap_or("full"),
                    );
                    let path = backend
                        .map(|value| value.path.as_str())
                        .filter(|path| !path.trim().is_empty())
                        .filter(|path| {
                            matches!(
                                kind,
                                crate::memory::MemoryKind::Full | crate::memory::MemoryKind::Graph
                            ) || !path.to_ascii_lowercase().ends_with(".grafeo")
                        })
                        .or_else(|| {
                            config
                                .graph_memory
                                .as_ref()
                                .filter(|graph| graph.enabled)
                                .map(|graph| graph.path.as_str())
                        });
                    crate::memory::recall(workspace, kind, path, &request.prompt, 8)
                };
                let system_prompt =
                    crate::system_prompt::build(&crate::system_prompt::PromptContext {
                        profile_prompt: &config.system_prompt,
                        prompt_mode: &config.prompt_mode,
                        workspace,
                        tool_ids: &prompt_tools,
                        language: config.language.as_deref(),
                        auto_compact: config.auto_compact,
                        has_mcp,
                        memory_layers: &config.memory_layers,
                        memory_notes: &memory_notes,
                    });

                let mut builder = Agent::builder()
                    .provider_boxed(provider)
                    .model(model_id.clone())
                    .tools(tools)
                    .system_prompt(system_prompt)
                    // The builder takes a policy by value; ArcPolicy forwards to the
                    // chosen strategy (or to the permission bridge).
                    .permission_policy(ArcPolicy(policy))
                    // 0 is the "unlimited" sentinel from the profile; the runner
                    // still needs a concrete u32 ceiling, so use its maximum.
                    .max_turns(if config.max_turns == 0 {
                        u32::MAX
                    } else {
                        config.max_turns
                    })
                    .max_tokens(config.max_tokens.max(256))
                    // Keep a full working set of tool results. The upstream 50k
                    // default rewrote older reads to "[truncated]" in a normal
                    // multi-file session; auto-compact still guards the context.
                    .tool_result_budget(240_000)
                    .auto_compact(config.auto_compact)
                    .compact_threshold(config.compact_threshold.clamp(0.4, 0.98))
                    .session_id(session_id.clone());

                if !previous_messages.is_empty() {
                    builder = builder.with_messages(previous_messages);
                }

                if let Some(temperature) = config.temperature {
                    builder = builder.temperature(temperature.clamp(0.0, 2.0));
                }
                // Always forward the level/budget, including off (0 / "off").
                // Providers translate that into their own off switch; dropping
                // it would leave Gemini and reasoning models thinking by
                // default. The named level drives effort-style providers
                // (OpenAI-compatible, Grok, gateways) where a bare budget is
                // silently ignored; the clamped budget serves the rest.
                let ceiling = config.max_tokens.saturating_sub(1024).clamp(256, 64_000);
                if let Some(level) = config
                    .thinking_level
                    .as_deref()
                    .map(str::trim)
                    .filter(|level| !level.is_empty())
                {
                    builder = builder.thinking_level(level);
                    let budget = config.thinking_budget.unwrap_or_else(|| {
                        match level.to_ascii_lowercase().as_str() {
                            "off" | "none" => 0,
                            "low" | "minimal" | "min" => 1024,
                            "high" => 8192,
                            "max" | "maximum" | "xhigh" => 32768,
                            _ => 4096,
                        }
                    });
                    builder = builder.thinking_budget(budget.min(ceiling));
                } else if let Some(budget) = config.thinking_budget {
                    builder = builder.thinking_budget(budget.min(ceiling));
                }

                if let Some(path) = workspace {
                    builder = builder.working_dir(path);
                }

                let agent = Arc::new(builder.build().map_err(|error| error.to_string())?);

                (
                    agent,
                    request.provider.kind.clone(),
                    model_id,
                    Arc::new(AtomicBool::new(false)),
                    Arc::new(AtomicBool::new(false)),
                    Arc::new(Mutex::new(VecDeque::new())),
                    Arc::new(AtomicBool::new(false)),
                    Arc::new(Mutex::new(())),
                    false,
                )
            }
        };

    if rebuilding {
        // A rebuilt agent has no live permission waiters; drop leftovers so a
        // stale approval can never be answered against the new session.
        state.drop_pending_for(&session_id);
    }

    {
        // A poisoned lock must fail the start here, before `running` is set
        // and the task spawns: an uninserted handle would leave an orphan run
        // that cancel/inject/status can never reach.
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|_| "runtime lock poisoned".to_string())?;
        sessions.insert(
            session_id.clone(),
            SessionHandle {
                agent: Arc::clone(&agent),
                provider: provider_name.clone(),
                model: model_name.clone(),
                signature,
                seq: Arc::clone(&seq),
                running: Arc::clone(&running),
                cancelled: Arc::clone(&cancelled),
                queue: Arc::clone(&queue),
                discard: Arc::clone(&discard),
                persist: Arc::clone(&persist),
            },
        );
    }

    running.store(true, Ordering::SeqCst);
    cancelled.store(false, Ordering::SeqCst);

    sink.emit(AgentWireEvent::SessionStarted {
        provider: provider_name.clone(),
        model: model_name.clone(),
    });

    if restored_messages > 0 {
        sink.emit(AgentWireEvent::SessionLoaded {
            id: session_id.clone(),
            message_count: restored_messages,
        });
    }

    let info = AgentSessionInfo {
        session_id: session_id.clone(),
        provider: provider_name.clone(),
        model: model_name.clone(),
        reused,
    };

    // Owned copies for the background task: the request borrows the workspace
    // path and the graph settings for the duration of this call.
    let memory_workspace = request
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from);
    let memory_backend = request.config.memory_backend.clone();
    let memory_kind = crate::memory::MemoryKind::parse(
        memory_backend
            .as_ref()
            .map(|backend| backend.kind.as_str())
            .unwrap_or("full"),
    );
    let memory_path = memory_backend
        .as_ref()
        .map(|backend| backend.path.trim().to_string())
        .filter(|path| !path.is_empty())
        .filter(|path| {
            // A `.grafeo` file left over from a graph backend is not a
            // directory. Ignoring it lets flat/custom fall back to the
            // standard memory folder instead of creating a folder named
            // `memory.grafeo`.
            matches!(
                memory_kind,
                crate::memory::MemoryKind::Full | crate::memory::MemoryKind::Graph
            ) || !path.to_ascii_lowercase().ends_with(".grafeo")
        })
        .or_else(|| {
            request
                .config
                .graph_memory
                .as_ref()
                .filter(|graph| graph.enabled)
                .map(|graph| graph.path.clone())
        });

    // Where per-turn snapshots live; cloned before the task because `State`
    // cannot cross into a 'static future.
    let checkpoint_root = state.checkpoints_dir();

    tauri::async_runtime::spawn(async move {
        let (attachment_notes, attachment_blocks) = prepare_attachments(&request.attachments);
        let mut prompt = if attachment_notes.is_empty() {
            request.prompt
        } else {
            format!("{}{}", request.prompt, attachment_notes)
        };
        let mut turn_blocks = attachment_blocks;
        // A capacity spike should not throw the user's message away: retry a
        // clean attempt twice before reporting the failure.
        const RETRY_LIMIT: u32 = 2;
        let mut retries = 0u32;

        loop {
            // Cancel pressed during backoff (or before the first attempt)
            // lands here, before anything new is pushed onto the history.
            if cancelled.load(Ordering::SeqCst) {
                sink.emit(AgentWireEvent::Cancelled);
                break;
            }
            // Each queued follow-up turn gets its own checkpoint.
            let _turn = checkpoint_root
                .as_deref()
                .map(|root| crate::checkpoints::begin(root, &session_id, &prompt));
            let mut stream = agent.run_stream_with_attachments(&prompt, turn_blocks.clone());
            let mut failed = false;
            let mut terminal = false;
            // Text or a tool call means the provider already answered, so a
            // retry would duplicate output.
            let mut answered = false;
            let mut transient: Option<String> = None;
            // Captured before `map_event` consumes the terminal event.
            let mut reply_text = String::new();
            let mut tool_count = 0u32;

            while let Some(event) = stream.next().await {
                let complete = matches!(&event, AgentEvent::Complete(_));
                let error = matches!(&event, AgentEvent::Error(_));
                let stopped = cancelled.load(Ordering::SeqCst);

                if let AgentEvent::Complete(output) = &event {
                    reply_text = output.text().to_string();
                    tool_count = output.tool_calls.len() as u32;
                }

                if matches!(
                    &event,
                    AgentEvent::TextDelta(_)
                        | AgentEvent::ThinkingDelta(_)
                        | AgentEvent::ToolStart { .. }
                ) {
                    answered = true;
                }

                if error
                    && !stopped
                    && !answered
                    && retries < RETRY_LIMIT
                    && let AgentEvent::Error(message) = &event
                    && is_transient_failure(message)
                {
                    transient = Some(message.clone());
                }

                // A cancellation surfaces as an agent error; report it once as
                // `cancelled` instead of leaking the internal message. A
                // transient failure that will be retried stays hidden too.
                if transient.is_none()
                    && !(error && stopped)
                    && let Some(wire) = map_event(event)
                {
                    sink.emit(wire);
                }

                if complete || error {
                    failed = error && !stopped;
                    terminal = true;
                    break;
                }
            }

            // The manifest is already on disk; closing the recorder keeps a
            // retried attempt from appending to the same turn.
            crate::checkpoints::end(&session_id);

            if cancelled.load(Ordering::SeqCst) {
                sink.emit(AgentWireEvent::Cancelled);
                break;
            }

            if transient.is_some() {
                retries += 1;
                // Let the UI explain the pause (attempt count + the failure
                // itself, in the single live status line), then back off:
                // 2s, then 5s.
                let detail: String = transient
                    .as_deref()
                    .unwrap_or("")
                    .chars()
                    .map(|c| if c == '\n' || c == '\r' { ' ' } else { c })
                    .take(140)
                    .collect();
                let detail = detail.trim();
                sink.emit(AgentWireEvent::Status {
                    message: if detail.is_empty() {
                        format!("retry:{retries}/{RETRY_LIMIT}")
                    } else {
                        format!("retry:{retries}/{RETRY_LIMIT}:{detail}")
                    },
                });
                let seconds = if retries == 1 { 2 } else { 5 };
                // The failed attempt already pushed the user prompt into the
                // agent history; rewind it so the retry does not duplicate
                // the prompt (and the duplicate is never persisted).
                agent.rewind_last_turn();
                // Cancellable backoff: wake promptly when the user stops the
                // turn; the loop-top check then reports the cancellation
                // instead of launching another attempt.
                for _ in 0..(seconds * 10) {
                    if cancelled.load(Ordering::SeqCst) {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
                continue;
            }

            if failed {
                break;
            }
            if !terminal {
                sink.emit(AgentWireEvent::Error {
                    message: "agent stream ended unexpectedly".into(),
                });
                break;
            }

            // Automatic memory: extract durable statements, write the flat
            // file + graph node, refresh MEMORY.md, and check the consolidation
            // gates. The helper opens and drops the database synchronously, so
            // the handle never crosses an await point and failures never fail
            // the turn.
            if let Err(error) = crate::memory::record(
                memory_workspace.as_deref(),
                memory_kind,
                memory_path.as_deref(),
                &session_id,
                &prompt,
                &reply_text,
                tool_count,
            ) {
                eprintln!("memory: {error}");
            }

            let next = queue.lock().ok().and_then(|mut queue| queue.pop_front());
            match next {
                Some(turn) => {
                    sink.emit(AgentWireEvent::Injected {
                        message: turn.prompt.clone(),
                        queued: false,
                    });
                    prompt = turn.prompt;
                    turn_blocks = turn.attachments;
                    retries = 0;
                }
                None => break,
            }
        }

        running.store(false, Ordering::SeqCst);

        // A follow-up queued after the loop's last pop (a slow provider, an
        // error, or a cancellation) will never run. Drop it here, once the flag
        // is off, and tell the UI so it does not keep a phantom message that
        // looks sent. `agent_inject` re-checks the flag under the queue lock, so
        // anything arriving later is rejected instead of lingering for the next
        // turn.
        let dropped = queue
            .lock()
            .map(|mut queue| queue.drain(..).count())
            .unwrap_or(0);
        if dropped > 0 {
            sink.emit(AgentWireEvent::InjectDropped { count: dropped });
        }

        // Persist after every terminal outcome (complete, cancel, error) so the
        // next run of the app can pick the conversation up where it stopped.
        // The lock is shared with `discard_session`, so a delete that lands
        // while the turn is finishing either prevents this write or happens
        // after it; the file is never resurrected.
        if let Some(path) = persist_path {
            let _guard = persist
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if !discard.load(Ordering::SeqCst) {
                match write_session(&path, &provider_name, &model_name, &agent.messages()) {
                    Ok(()) => {
                        sink.emit(AgentWireEvent::SessionSaved {
                            id: session_id.clone(),
                        });
                    }
                    Err(error) => {
                        sink.emit(AgentWireEvent::Error {
                            message: format!("failed to save transcript: {error}"),
                        });
                    }
                }
            }
        }
    });

    Ok(info)
}

#[tauri::command]
pub fn agent_cancel(state: State<'_, AgentRuntime>, session_id: String) -> Result<(), String> {
    {
        let sessions = state.sessions.lock().map_err(|_| "runtime lock poisoned")?;
        let handle = sessions.get(&session_id).ok_or("unknown session")?;
        handle.cancelled.store(true, Ordering::SeqCst);
        handle.agent.cancel();
    }
    state.drop_pending_for(&session_id);
    Ok(())
}

#[tauri::command]
pub fn agent_inject(
    state: State<'_, AgentRuntime>,
    session_id: String,
    message: String,
    attachments: Option<Vec<AttachmentInput>>,
) -> Result<(), String> {
    if message.trim().is_empty() {
        return Err("empty message".into());
    }
    let sessions = state.sessions.lock().map_err(|_| "runtime lock poisoned")?;
    let handle = sessions.get(&session_id).ok_or("unknown session")?;
    if !handle.running.load(Ordering::SeqCst) {
        return Err("session-idle".into());
    }
    let mut queue = handle.queue.lock().map_err(|_| "queue lock poisoned")?;
    // The turn can finish between the flag check and the lock. The runtime
    // flips the flag before draining, so a second check here means a message is
    // either queued before the drain (and reported as dropped) or rejected.
    if !handle.running.load(Ordering::SeqCst) {
        return Err("session-idle".into());
    }
    let (notes, blocks) = prepare_attachments(attachments.as_deref().unwrap_or(&[]));
    let prompt = if notes.is_empty() {
        message
    } else {
        format!("{message}{notes}")
    };
    queue.push_back(QueuedTurn {
        prompt,
        attachments: blocks,
    });
    Ok(())
}

/// Drops the last prompt and its answer from the live agent.
///
/// The UI calls this before retrying a failed turn or regenerating a reply so
/// the model does not receive the same prompt twice. An unknown session is not
/// an error: the next start builds a fresh agent anyway.
#[tauri::command]
pub fn agent_rewind(state: State<'_, AgentRuntime>, session_id: String) -> Result<usize, String> {
    {
        let sessions = state.sessions.lock().map_err(|_| "runtime lock poisoned")?;
        if let Some(handle) = sessions.get(&session_id) {
            if handle.running.load(Ordering::SeqCst) {
                return Err("a turn is already running in this session".into());
            }
            return Ok(handle.agent.rewind_last_turn());
        }
    }

    // The pane was reloaded or reopened, so there is no live agent: trim the
    // transcript the next start will restore instead.
    let Some(path) = state.store_path(&session_id) else {
        return Ok(0);
    };
    Ok(trim_last_turn(&path))
}

#[tauri::command]
pub fn agent_respond_permission(
    state: State<'_, AgentRuntime>,
    request_id: String,
    decision: String,
    reason: Option<String>,
) -> Result<(), String> {
    let mut pending = state
        .pending
        .lock()
        .map_err(|_| "permission lock poisoned")?;
    let (_, sender) = pending
        .remove(&request_id)
        .ok_or("unknown permission request")?;

    let decision = match decision.as_str() {
        "allow" => PermissionDecision::Allow,
        "allow-once" => PermissionDecision::AllowOnce,
        "allow-session" => PermissionDecision::AllowForSession,
        "deny" => {
            PermissionDecision::Deny(reason.unwrap_or_else(|| "denied from the UI".to_string()))
        }
        other => return Err(format!("unknown decision: {other}")),
    };

    sender
        .send(decision)
        .map_err(|_| "permission request already resolved".to_string())
}

#[tauri::command]
pub fn agent_respond_question(
    state: State<'_, AgentRuntime>,
    request_id: String,
    answer: String,
) -> Result<(), String> {
    let mut pending = state.answers.lock().map_err(|_| "question lock poisoned")?;
    let (_, sender) = pending
        .remove(&request_id)
        .ok_or("unknown question request")?;
    sender
        .send(answer)
        .map_err(|_| "question request already resolved".to_string())
}

#[tauri::command]
pub fn agent_status(
    state: State<'_, AgentRuntime>,
    session_id: String,
) -> Option<AgentSessionStatus> {
    let sessions = state.sessions.lock().ok()?;
    let handle = sessions.get(&session_id)?;
    Some(AgentSessionStatus {
        session_id: session_id.clone(),
        provider: handle.provider.clone(),
        model: handle.model.clone(),
        running: handle.running.load(Ordering::SeqCst),
        plan_mode: crate::plan::is_active(&session_id),
    })
}

#[tauri::command]
pub fn agent_close(state: State<'_, AgentRuntime>, session_id: String) -> Result<(), String> {
    {
        let mut sessions = state.sessions.lock().map_err(|_| "runtime lock poisoned")?;
        if let Some(handle) = sessions.remove(&session_id) {
            handle.cancelled.store(true, Ordering::SeqCst);
            handle.agent.cancel();
        }
    }
    state.drop_pending_for(&session_id);
    state.forget_allowed(&session_id);
    crate::plan::clear(&session_id);
    Ok(())
}

/// Adapter so an `Arc<dyn PermissionPolicy>` can be handed to the builder,
/// which expects `impl PermissionPolicy` by value.
struct ArcPolicy(Arc<dyn PermissionPolicy>);

#[async_trait]
impl PermissionPolicy for ArcPolicy {
    async fn check(&self, request: &PermissionRequest) -> PermissionDecision {
        self.0.check(request).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(kind: &str, key: &str) -> ProviderInput {
        ProviderInput {
            kind: kind.into(),
            base_url: "https://example.invalid/v1".into(),
            api_key: key.into(),
            model: "test-model".into(),
            headers: Vec::new(),
        }
    }

    #[test]
    fn provider_requires_a_key() {
        let error = build_provider(&provider("google", "  "))
            .err()
            .expect("an empty key must fail");
        assert!(error.contains("API key"), "unexpected error: {error}");
    }

    #[test]
    fn attachments_become_content_blocks_and_prompt_text() {
        use base64::Engine as _;
        let encode = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
        let inputs = vec![
            AttachmentInput {
                name: "screenshot.png".into(),
                mime: "image/png".into(),
                data: encode(&[0x89, b'P', b'N', b'G']),
            },
            AttachmentInput {
                name: "paper.pdf".into(),
                mime: "application/pdf".into(),
                data: encode(b"%PDF-1.7"),
            },
            AttachmentInput {
                name: "notes.md".into(),
                mime: "text/markdown".into(),
                data: encode(b"I prefer tabs over spaces."),
            },
            AttachmentInput {
                name: "broken.bin".into(),
                mime: "image/png".into(),
                data: "!!!not base64!!!".into(),
            },
        ];

        let (notes, blocks) = prepare_attachments(&inputs);
        // The image and the PDF travel as provider blocks; the markdown is
        // inlined as text so even a text-only model still sees it.
        assert_eq!(blocks.len(), 2);
        assert!(matches!(blocks[0], ContentBlock::Image { .. }));
        assert!(matches!(blocks[1], ContentBlock::Document { .. }));
        assert!(notes.contains("screenshot.png"));
        assert!(notes.contains("paper.pdf"));
        assert!(notes.contains("I prefer tabs over spaces."));
        assert!(notes.contains("unreadable attachment"));
    }

    /// The agent must receive the model chosen in Settings; cersei otherwise
    /// falls back to an Anthropic id that Gemini rejects with a 404.
    #[test]
    fn agent_model_always_overrides_the_runner_default() {
        assert_eq!(
            agent_model("google", "  gemini-3.6-flash  "),
            "gemini-3.6-flash"
        );
        assert!(agent_model("google", "").starts_with("gemini"));
        assert!(agent_model("grok", "").starts_with("gpt"));
    }

    #[test]
    fn ask_schema_stays_a_plain_object_for_strict_providers() {
        let schema = ask_user_schema();
        // OpenAI/Gemini-style validators reject function schemas whose top
        // level is a combinator, and the whole request then fails with HTTP 400.
        for key in ["anyOf", "oneOf", "allOf", "not", "enum", "const"] {
            assert!(
                schema.get(key).is_none(),
                "top-level `{key}` breaks strict providers"
            );
        }
        assert_eq!(schema["type"], "object");
        assert_eq!(schema["required"], serde_json::json!(["questions"]));
        // The legacy single-question shape is still normalised in `parse_questions`.
        assert!(schema["properties"]["question"].is_object());
        assert_eq!(
            schema["properties"]["questions"]["items"]["required"],
            serde_json::json!(["question"])
        );
    }

    #[test]
    fn parses_single_and_multiple_questions() {
        let single = parse_questions(&serde_json::json!({
            "question": "Which model?",
            "options": ["A", { "label": "B" }, { "text": "C" }, ""]
        }));
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].question, "Which model?");
        assert_eq!(
            single[0].options,
            vec!["A".to_string(), "B".to_string(), "C".to_string()]
        );
        assert!(single[0].header.is_none());

        let multi = parse_questions(&serde_json::json!({
            "questions": [
                { "header": "Scope", "question": "Which files?", "options": ["src"] },
                { "prompt": "Which branch?" }
            ]
        }));
        assert_eq!(multi.len(), 2);
        assert_eq!(multi[0].header.as_deref(), Some("Scope"));
        assert_eq!(multi[0].options, vec!["src".to_string()]);
        assert_eq!(multi[1].question, "Which branch?");
        assert!(multi[1].options.is_empty());

        assert!(parse_questions(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn busy_providers_are_retried_but_bad_requests_are_not() {
        let busy = r#"Provider error: HTTP 503: {"error":{"code":503,"status":"UNAVAILABLE"}}"#;
        assert!(is_transient_failure(busy));
        assert!(is_transient_failure("HTTP 429: RESOURCE_EXHAUSTED"));
        assert!(is_transient_failure(
            "This model is currently experiencing high demand"
        ));

        let missing = r#"Provider error: HTTP 404: {"error":{"message":"models/x is not found"}}"#;
        assert!(!is_transient_failure(missing));
        assert!(!is_transient_failure("no API key configured"));
    }

    #[test]
    fn builds_google_and_openai_compatible_providers() {
        assert!(build_provider(&provider("google", "key")).is_ok());
        assert!(build_provider(&provider("grok", "key")).is_ok());
        assert!(build_provider(&provider("custom", "key")).is_ok());
    }

    #[test]
    fn ollama_works_without_a_user_key() {
        assert!(build_provider(&provider("ollama", "")).is_ok());
        assert_eq!(agent_model("ollama", ""), "llama3.2");
        // Every other provider still needs a real key.
        assert!(build_provider(&provider("custom", "")).is_err());
    }

    #[test]
    fn session_transcript_round_trips_through_jsonl() {
        use cersei::types::{MessageContent, Role};

        let dir = std::env::temp_dir().join(format!(
            "cersei-session-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or(0)
        ));
        let path = dir.join("agent-test.jsonl");
        let messages = vec![
            Message {
                role: Role::User,
                content: MessageContent::Text("مرحبا".into()),
                id: None,
                metadata: None,
            },
            Message {
                role: Role::Assistant,
                content: MessageContent::Text("hello".into()),
                id: None,
                metadata: None,
            },
        ];

        write_session(&path, "google", "gemini-test", &messages).unwrap();
        let loaded = read_session(&path).unwrap();
        assert_eq!(loaded.len(), 2);
        assert!(matches!(
            &loaded[0].content,
            MessageContent::Text(text) if text == "مرحبا"
        ));
        assert!(matches!(&loaded[1].content, MessageContent::Text(text) if text == "hello"));

        // A missing file must look like an empty conversation, never an error.
        assert!(read_session(&dir.join("missing.jsonl")).unwrap().is_empty());

        // A corrupt line must surface as an error, never as an empty
        // conversation the next write would silently replace.
        let corrupt = dir.join("agent-corrupt.jsonl");
        std::fs::write(&corrupt, "{\"kind\":\"meta\"}\n{not json}\n").unwrap();
        assert!(read_session(&corrupt).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn runtime_config_accepts_camel_case_mcp_servers() {
        let config: RuntimeConfig = serde_json::from_value(serde_json::json!({
            "mcpServers": [{
                "name": "filesystem",
                "transport": "stdio",
                "command": "npx",
                "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
                "url": "",
                "env": {}
            }]
        }))
        .expect("camelCase mcpServers must deserialize");

        assert_eq!(config.mcp_servers.len(), 1);
        assert_eq!(config.mcp_servers[0].name, "filesystem");
        assert_eq!(config.mcp_servers[0].args.len(), 3);
    }

    #[test]
    fn mcp_tools_get_a_safe_model_facing_prefix() {
        assert_eq!(mcp_tool_prefix("filesystem"), "filesystem");
        assert_eq!(mcp_tool_prefix("my server"), "my_server");
        assert_eq!(mcp_tool_prefix("a/b.c"), "a_b_c");
    }

    #[test]
    fn store_paths_stay_inside_the_session_folder() {
        let runtime = AgentRuntime::default();
        assert!(runtime.store_path("agent-x").is_none());

        runtime.set_store_dir(PathBuf::from("sessions"));
        let path = runtime.store_path("agent/a b").expect("a path after setup");
        assert_eq!(
            path.file_name().and_then(|name| name.to_str()),
            Some("agent_a_b.jsonl")
        );
        assert_eq!(path.parent(), Some(Path::new("sessions")));
    }

    #[test]
    fn workspace_guard_accepts_files_after_canonicalize() {
        let dir = std::env::temp_dir().join(format!(
            "cersei-guard-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("inside.txt");
        std::fs::write(&file, "x").unwrap();

        // `canonicalize` is what the guard sees for an existing path; on Windows
        // it returns a `\\?\` verbatim path, which used to fail the root check.
        let root = strip_verbatim(&std::fs::canonicalize(&dir).unwrap());
        let root_key = path_key(&root);
        let separator = if cfg!(windows) { '\\' } else { '/' };
        let prefix = format!("{root_key}{separator}");

        let inside = resolve_key(&root, file.to_str().unwrap());
        assert!(inside == root_key || inside.starts_with(&prefix));

        let outside = resolve_key(&root, "..");
        assert!(!outside.starts_with(&prefix));
        assert!(!outside.is_empty());

        // Writes use the same boundary as reads.
        let guard = WorkspaceGuard::new(Box::new(EchoTool("Write")), &root, &["file_path"]);
        assert!(guard.accepts(&resolve_key(&guard.root, "src/main.rs")));
        assert!(!guard.accepts(&resolve_key(&guard.root, "../escape.txt")));
        if cfg!(windows) {
            assert!(!guard.accepts(&resolve_key(&guard.root, r"C:\Windows\System32\evil.dll")));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    struct EchoTool(&'static str);

    #[async_trait]
    impl Tool for EchoTool {
        fn name(&self) -> &str {
            self.0
        }
        fn description(&self) -> &str {
            "test double"
        }
        fn input_schema(&self) -> Value {
            serde_json::json!({ "type": "object" })
        }
        async fn execute(
            &self,
            _input: Value,
            _ctx: &cersei::tools::ToolContext,
        ) -> cersei::tools::ToolResult {
            cersei::tools::ToolResult::success("executed")
        }
    }

    #[test]
    fn maps_stream_and_terminal_events() {
        match map_event(AgentEvent::TextDelta("hello".into())) {
            Some(AgentWireEvent::TextDelta { delta }) => assert_eq!(delta, "hello"),
            _ => panic!("text delta was not mapped"),
        }

        match map_event(AgentEvent::ToolPermissionCheck {
            name: "Read".into(),
            id: "tool-1".into(),
            level: cersei::tools::PermissionLevel::ReadOnly,
        }) {
            Some(AgentWireEvent::ToolPermission { id, level, .. }) => {
                assert_eq!(id, "tool-1");
                assert_eq!(level, "read-only");
            }
            _ => panic!("permission check was not forwarded to the UI"),
        }
    }

    #[test]
    fn tool_end_forwards_metadata_to_the_ui() {
        let event = AgentEvent::ToolEnd {
            name: "Skill".into(),
            id: "tool-1".into(),
            result: "skill body".into(),
            is_error: false,
            duration: std::time::Duration::from_millis(12),
            compression: None,
            metadata: Some(serde_json::json!({
                "skill_name": "review",
                "format": "Preset",
                "bundled": true
            })),
        };

        match map_event(event) {
            Some(AgentWireEvent::ToolEnd {
                metadata,
                compression,
                duration_ms,
                ..
            }) => {
                let metadata = metadata.expect("metadata should survive the mapping");
                assert_eq!(metadata["skill_name"], "review");
                assert_eq!(metadata["format"], "Preset");
                assert!(compression.is_none());
                assert_eq!(duration_ms, 12);
            }
            _ => panic!("tool end was not mapped"),
        }
    }

    #[test]
    fn labels_are_stable_for_the_wire_contract() {
        assert_eq!(stop_reason_label(&StopReason::EndTurn), "end_turn");
        assert_eq!(stop_reason_label(&StopReason::MaxTokens), "max_tokens");
        assert_eq!(
            permission_label(cersei::tools::PermissionLevel::Write),
            "write"
        );
        assert_eq!(warning_label(WarningState::Critical), "critical");
        assert_eq!(compact_label(CompactReason::ThresholdExceeded), "threshold");
    }

    /// Every tool cersei 0.2.6 ships (minus the `vms` feature) must be
    /// selectable from the settings UI.
    #[test]
    fn every_builtin_tool_can_be_selected() {
        let ids = [
            "read",
            "write",
            "edit",
            "multiEdit",
            "applyPatch",
            "glob",
            "grep",
            "codeSearch",
            "notebookEdit",
            "bash",
            "powershell",
            "webFetch",
            "enterPlanMode",
            "exitPlanMode",
            "todoWrite",
            "cronCreate",
            "cronList",
            "cronDelete",
            "sleep",
            "remoteTrigger",
            "sendMessage",
            "taskCreate",
            "taskGet",
            "taskUpdate",
            "taskList",
            "taskStop",
            "taskOutput",
            "enterWorktree",
            "exitWorktree",
            "askUser",
            "syntheticOutput",
            "config",
            "lsp",
            "toolSearch",
            "skill",
        ];

        // `askUser` needs the runtime event sink, so it is registered after this
        // function; every other id must resolve here.
        let tool_ids: Vec<String> = ids
            .iter()
            .filter(|id| **id != "askUser")
            .map(|id| id.to_string())
            .collect();
        let tools = build_tools(
            &tool_ids,
            Some(std::path::Path::new(".")),
            &[],
            &[],
            &[],
            true,
        );
        // On Windows `bash` and `powershell` both resolve to PowerShellTool, and
        // duplicate names are dropped, so one fewer tool is expected there.
        let expected = if cfg!(windows) {
            tool_ids.len() - 1
        } else {
            tool_ids.len()
        };
        assert_eq!(tools.len(), expected, "one tool per id, no duplicates");
    }

    #[test]
    fn tool_ids_expand_to_concrete_tools() {
        let shell = build_tools(&["shell".into()], None, &[], &[], &[], true);
        let expected_shell = if cfg!(windows) { 1 } else { 2 };
        assert_eq!(
            shell.len(),
            expected_shell,
            "legacy id: Bash + PowerShell (PowerShell only on Windows)"
        );

        let editing = build_tools(
            &["edit".into(), "multiEdit".into(), "applyPatch".into()],
            None,
            &[],
            &[],
            &[],
            true,
        );
        assert_eq!(editing.len(), 3, "Edit + MultiEdit + ApplyPatch");

        let deduped = build_tools(&["bash".into(), "shell".into()], None, &[], &[], &[], true);
        let expected_deduped = if cfg!(windows) { 1 } else { 2 };
        assert_eq!(
            deduped.len(),
            expected_deduped,
            "Bash is registered only once"
        );

        let empty = build_tools(
            &["memory".into(), "unknown".into()],
            None,
            &[],
            &[],
            &[],
            true,
        );
        assert!(empty.is_empty());

        // The wildcard resolves to every tool the app can actually run.
        let all = build_tools(&["*".into()], None, &[], &[], &[], true);
        let names: Vec<&str> = all.iter().map(|tool| tool.name()).collect();
        assert!(names.contains(&"Read"));
        assert!(names.contains(&"Write"));
        assert!(names.contains(&"Skill"));
        for unavailable in [
            "EnterWorktree",
            "ExitWorktree",
            "CronCreate",
            "RemoteTrigger",
            "Config",
            "TaskCreate",
            "SendMessage",
        ] {
            assert!(
                !names.contains(&unavailable),
                "{unavailable} has no backend here and must stay out of the wildcard"
            );
        }
    }

    #[test]
    fn mcp_descriptions_are_trimmed_for_the_model() {
        let short = "Search the web.";
        assert_eq!(clamp_tool_description(short), short);

        let long = format!("{} More marketing copy follows here.", "x".repeat(400));
        let clamped = clamp_tool_description(&long);
        assert!(clamped.chars().count() <= 302);
        assert!(clamped.ends_with('…'));

        let sentences = format!("First sentence. {}", "y".repeat(400));
        assert!(clamp_tool_description(&sentences).starts_with("First sentence…"));
    }

    #[test]
    fn write_guards_see_patch_targets_and_outside_paths() {
        let targets = patch_targets(
            "--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1 +1 @@\n-x\n+y\n\
             --- a/../escape.rs\n+++ b/../escape.rs\n",
        );
        assert_eq!(targets, vec!["src/main.rs", "../escape.rs"]);

        let empty = patch_targets("not a patch");
        assert!(empty.is_empty());
    }

    #[test]
    fn skill_tool_is_added_once_per_setting() {
        let tools = build_tools(&["skill".into()], None, &[], &[], &[], true);
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name(), "Skill");
    }

    #[test]
    fn skill_scope_all_vs_selected() {
        let bridge = |allow_all: bool| SkillBridge {
            inner: cersei::tools::skill_tool::SkillTool::new(),
            disabled: vec!["blocked".into()],
            allowed: vec!["allowed".into()],
            allow_all,
        };

        // "all" means every enabled skill; the global disable list still wins.
        let all = bridge(true);
        assert!(!all.blocked("anything"));
        assert!(all.blocked("blocked"));

        // "selected" means exactly the list; empty would mean no skills.
        let selected = bridge(false);
        assert!(selected.blocked("anything"));
        assert!(!selected.blocked("allowed"));
        assert!(selected.blocked("blocked"));

        let none = SkillBridge {
            inner: cersei::tools::skill_tool::SkillTool::new(),
            disabled: Vec::new(),
            allowed: Vec::new(),
            allow_all: false,
        };
        assert!(none.blocked("cersei-architecture"));
    }

    #[test]
    fn trimming_a_session_keeps_the_header_and_drops_the_last_turn() {
        use cersei::types::Role;

        let dir = std::env::temp_dir().join(format!(
            "cersei-rewind-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.jsonl");

        let header = r#"{"kind":"meta","provider":"google","model":"gemini","title":"Keep me","updatedAt":1}"#;
        let messages = [
            Message::user("first"),
            Message::assistant("one"),
            Message::user("second"),
            Message::assistant("two"),
        ];
        let mut text = String::from(header);
        text.push('\n');
        for message in &messages {
            text.push_str(&serde_json::to_string(message).unwrap());
            text.push('\n');
        }
        std::fs::write(&path, &text).unwrap();

        assert_eq!(trim_last_turn(&path), 2);

        let saved = std::fs::read_to_string(&path).unwrap();
        let mut lines = saved.lines();
        assert_eq!(lines.next().unwrap(), header);
        let rows: Vec<Message> = lines
            .filter(|line| !line.trim().is_empty())
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].role, Role::User);
        assert_eq!(rows[0].get_all_text(), "first");
        assert_eq!(rows[1].get_all_text(), "one");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn trimming_a_session_without_a_prompt_is_a_noop() {
        let dir = std::env::temp_dir().join(format!(
            "cersei-rewind-empty-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.jsonl");
        std::fs::write(&path, "{\"kind\":\"meta\"}\n").unwrap();

        assert_eq!(trim_last_turn(&path), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
