//! MCP server store, probes, and the authoring tools the agent uses.
//!
//! The store (`<app-data>/mcp/servers.json`) is the single source of truth: the
//! Settings dialog, the runtime, and the agent's `McpAddServer` tool all read and
//! write the same file, so a server the agent adds is visible everywhere.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cersei::mcp::{McpClient, McpServerConfig};
use cersei::prelude::async_trait;
use cersei::tools::{PermissionLevel, Tool, ToolCategory, ToolContext, ToolResult};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

pub const MCP_SCHEMA_VERSION: u32 = 1;

/// Windows launches `.exe` files through `CreateProcess`, which does not apply
/// `PATHEXT`. Bare shims such as `npx` are really `npx.cmd`, so resolve them
/// here before cersei tries to spawn the server.
pub fn resolve_command(command: &str) -> String {
    let trimmed = command.trim();
    if !cfg!(windows) || trimmed.is_empty() {
        return trimmed.to_string();
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(".exe") || lower.ends_with(".cmd") || lower.ends_with(".bat") {
        return trimmed.to_string();
    }
    if trimmed.contains('\\') || trimmed.contains('/') {
        return trimmed.to_string();
    }

    let path = match std::env::var_os("PATH") {
        Some(value) => value,
        None => return trimmed.to_string(),
    };

    for extension in [".cmd", ".bat", ".exe"] {
        let candidate = format!("{trimmed}{extension}");
        for directory in std::env::split_paths(&path) {
            if !directory.as_os_str().is_empty() && Path::new(&directory).join(&candidate).is_file()
            {
                return candidate;
            }
        }
    }

    trimmed.to_string()
}

/* ------------------------------------------------------------------ */
/* Store                                                              */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpServerRecord {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "default_transport")]
    pub transport: String,
    #[serde(default)]
    pub command: String,
    #[serde(default, deserialize_with = "de_args")]
    pub args: Vec<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub created_at: Option<u64>,
    #[serde(default)]
    pub updated_at: Option<u64>,
}

fn default_transport() -> String {
    "stdio".to_string()
}

fn default_enabled() -> bool {
    true
}

/// Models sometimes send `args` as one shell-ish string even though the schema
/// asks for an array. Accept both so an otherwise valid server is not rejected.
#[derive(Deserialize)]
#[serde(untagged)]
enum ArgsInput {
    List(Vec<String>),
    Text(String),
}

fn de_args<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(match Option::<ArgsInput>::deserialize(deserializer)? {
        Some(ArgsInput::List(list)) => list,
        Some(ArgsInput::Text(text)) => split_args(&text),
        None => Vec::new(),
    })
}

/// Splits an argument line the way a shell would, so a quoted path or a value
/// with spaces stays one argument instead of being torn apart.
pub fn split_args(input: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut started = false;

    for character in input.chars() {
        if escaped {
            current.push(character);
            escaped = false;
            started = true;
            continue;
        }
        if character == '\\' && quote.is_none() {
            escaped = true;
            started = true;
            continue;
        }
        if let Some(active) = quote {
            if character == active {
                quote = None;
            } else {
                current.push(character);
            }
            started = true;
            continue;
        }
        if character == '"' || character == '\'' {
            quote = Some(character);
            started = true;
            continue;
        }
        if character.is_whitespace() {
            if started {
                args.push(current.clone());
                current.clear();
                started = false;
            }
            continue;
        }
        current.push(character);
        started = true;
    }

    if started {
        args.push(current);
    }
    args
}

impl McpServerRecord {
    pub fn to_input(&self) -> McpServerInput {
        McpServerInput {
            name: self.name.clone(),
            transport: self.transport.clone(),
            command: self.command.clone(),
            args: self.args.clone(),
            url: self.url.clone(),
            env: self.env.clone(),
        }
    }
}

#[derive(Deserialize, Clone, Debug)]
pub struct McpServerInput {
    pub name: String,
    #[serde(default)]
    pub transport: String,
    #[serde(default)]
    pub command: String,
    #[serde(default, deserialize_with = "de_args")]
    pub args: Vec<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

impl McpServerInput {
    /// Adopt a frontend row into the store on first run.
    pub fn to_record(&self) -> McpServerRecord {
        McpServerRecord {
            id: String::new(),
            name: self.name.clone(),
            transport: if self.transport.trim().is_empty() {
                "stdio".to_string()
            } else {
                self.transport.clone()
            },
            command: self.command.clone(),
            args: self.args.clone(),
            url: self.url.clone(),
            env: self.env.clone(),
            enabled: true,
            created_at: None,
            updated_at: None,
        }
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct McpStoreFile {
    #[serde(default)]
    schema_version: u32,
    #[serde(default)]
    servers: Vec<McpServerRecord>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn slugify(name: &str) -> String {
    let slug: String = name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() {
                ch.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        format!("mcp-{}", now_secs())
    } else {
        slug
    }
}

pub fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("mcp");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.join("servers.json"))
}

/// True once the store file exists, even if it holds an empty list. Used to
/// distinguish "first run, migrate the frontend list" from "the user removed
/// every server on purpose".
pub fn store_exists(app: &AppHandle) -> bool {
    store_path(app).map(|path| path.is_file()).unwrap_or(false)
}

fn read_store(app: &AppHandle) -> McpStoreFile {
    let Ok(path) = store_path(app) else {
        return McpStoreFile::default();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return McpStoreFile::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn write_store(app: &AppHandle, store: &McpStoreFile) -> Result<(), String> {
    let path = store_path(app)?;
    let temp = path.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(store).map_err(|error| error.to_string())?;
    std::fs::write(&temp, body).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, &path).map_err(|error| error.to_string())
}

/// Trim and validate one server. Names are the identity used by the UI, the
/// runtime, and the agent tools, so they must be unique and space-free.
pub fn normalize_server(mut record: McpServerRecord) -> Result<McpServerRecord, String> {
    record.name = record.name.trim().to_string();
    if record.name.is_empty() {
        return Err("server name is required".into());
    }
    if record.name.chars().count() > 64 {
        return Err("server name is too long (max 64 characters)".into());
    }
    if record.name.chars().any(char::is_whitespace) {
        return Err("server name must not contain spaces; use dashes".into());
    }
    if record.id.trim().is_empty() {
        record.id = slugify(&record.name);
    }

    record.transport = match record.transport.trim().to_ascii_lowercase().as_str() {
        "sse" | "http" | "streamable-http" | "streamablehttp" | "remote" => "sse".to_string(),
        _ => "stdio".to_string(),
    };

    record.command = record.command.trim().to_string();
    record.url = record.url.trim().to_string();

    // Remote endpoints stay `sse` in the store: the UI must still show the URL
    // after a reload. `mcp_config` bridges them through `mcp-remote` at runtime,
    // so the transport cersei actually speaks is always stdio.
    if record.transport != "stdio" {
        if record.url.is_empty() {
            return Err("a remote server needs a url".into());
        }
    } else if record.command.is_empty() {
        return Err("a stdio server needs a command (for example `npx`)".into());
    }

    record.args = record
        .args
        .into_iter()
        .map(|arg| arg.trim().to_string())
        .filter(|arg| !arg.is_empty())
        .collect();

    Ok(record)
}

pub fn upsert_server(app: &AppHandle, record: McpServerRecord) -> Result<McpServerRecord, String> {
    let record = normalize_server(record)?;
    let mut store = read_store(app);
    let now = now_secs();

    let saved = if let Some(index) = store.servers.iter().position(|s| s.name == record.name) {
        let mut updated = record;
        updated.id = store.servers[index].id.clone();
        updated.created_at = store.servers[index].created_at.or(Some(now));
        updated.updated_at = Some(now);
        store.servers[index] = updated.clone();
        updated
    } else {
        let mut created = record;
        created.created_at = Some(now);
        created.updated_at = Some(now);
        store.servers.push(created.clone());
        created
    };

    store.schema_version = MCP_SCHEMA_VERSION;
    write_store(app, &store)?;
    Ok(saved)
}

pub fn remove_server(app: &AppHandle, name: &str) -> Result<bool, String> {
    let mut store = read_store(app);
    let before = store.servers.len();
    store.servers.retain(|server| server.name != name);
    let removed = store.servers.len() != before;
    if removed {
        write_store(app, &store)?;
    }
    Ok(removed)
}

/// Enabled servers as the runtime wants them.
pub fn load_enabled_servers(app: &AppHandle) -> Vec<McpServerInput> {
    read_store(app)
        .servers
        .into_iter()
        .filter(|server| server.enabled)
        .map(|server| server.to_input())
        .collect()
}

#[tauri::command]
pub fn mcp_servers_list(app: AppHandle) -> Vec<McpServerRecord> {
    read_store(&app).servers
}

#[tauri::command]
pub fn mcp_servers_save(
    app: AppHandle,
    servers: Vec<McpServerRecord>,
) -> Result<Vec<McpServerRecord>, String> {
    let mut store = McpStoreFile {
        schema_version: MCP_SCHEMA_VERSION,
        servers: Vec::new(),
    };
    let mut seen = HashSet::new();
    for server in servers {
        let server = normalize_server(server)?;
        if !seen.insert(server.name.clone()) {
            return Err(format!("duplicate MCP server name '{}'", server.name));
        }
        store.servers.push(server);
    }
    write_store(&app, &store)?;
    Ok(store.servers)
}

#[tauri::command]
pub fn mcp_servers_delete(app: AppHandle, name: String) -> Result<bool, String> {
    remove_server(&app, &name)
}

/* ------------------------------------------------------------------ */
/* Probe + cache                                                      */
/* ------------------------------------------------------------------ */

#[derive(Serialize)]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub schema: Value,
    /// Server-declared hints, kept so a warmed cache still classifies the tool
    /// as read-only or destructive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotations: Option<cersei::mcp::ToolAnnotations>,
}

#[derive(Serialize)]
pub struct McpProbeResult {
    pub server: String,
    pub status: String,
    pub error: Option<String>,
    pub tools: Vec<McpToolInfo>,
}

pub fn mcp_config(server: &McpServerInput) -> Option<McpServerConfig> {
    let remote = matches!(
        server.transport.trim().to_ascii_lowercase().as_str(),
        "sse" | "http" | "streamable-http" | "streamablehttp" | "remote"
    );

    // Remote endpoints go through `mcp-remote`, which is itself a stdio server.
    if remote {
        let url = server.url.trim();
        if url.is_empty() {
            return None;
        }
        return Some(McpServerConfig {
            name: server.name.clone(),
            command: Some(resolve_command("npx")),
            args: vec!["-y".to_string(), "mcp-remote".to_string(), url.to_string()],
            env: server.env.clone(),
            url: None,
            server_type: "stdio".to_string(),
        });
    }

    if server.command.trim().is_empty() {
        return None;
    }
    Some(McpServerConfig {
        name: server.name.clone(),
        command: Some(resolve_command(&server.command)),
        args: server.args.clone(),
        env: server.env.clone(),
        url: None,
        server_type: "stdio".to_string(),
    })
}

pub async fn probe_one(server: &McpServerInput, timeout: Duration) -> McpProbeResult {
    let Some(config) = mcp_config(server) else {
        return McpProbeResult {
            server: server.name.clone(),
            status: "error".into(),
            error: Some("unsupported transport or missing command".into()),
            tools: Vec::new(),
        };
    };

    match tokio::time::timeout(timeout, McpClient::connect(config)).await {
        Ok(Ok(client)) => McpProbeResult {
            server: server.name.clone(),
            status: "connected".into(),
            error: None,
            tools: client
                .tools
                .iter()
                .map(|tool| McpToolInfo {
                    name: tool.name.clone(),
                    description: tool.description.clone().unwrap_or_default(),
                    schema: tool.input_schema.clone(),
                    annotations: tool.annotations.clone(),
                })
                .collect(),
        },
        Ok(Err(error)) => McpProbeResult {
            server: server.name.clone(),
            status: "error".into(),
            error: Some(error.to_string()),
            tools: Vec::new(),
        },
        Err(_) => McpProbeResult {
            server: server.name.clone(),
            status: "error".into(),
            error: Some(format!(
                "timed out after {}s (the server printed no MCP response)",
                timeout.as_secs()
            )),
            tools: Vec::new(),
        },
    }
}

#[tauri::command]
pub async fn mcp_probe(servers: Vec<McpServerInput>) -> Vec<McpProbeResult> {
    let mut results = Vec::with_capacity(servers.len());
    for server in &servers {
        // Longer than the transport's own 60s request timeout so the transport
        // can report the server's stderr instead of a generic outer timeout.
        results.push(probe_one(server, Duration::from_secs(75)).await);
    }
    results
}

/// Cached tool definitions let a warm session start instantly: the tools are
/// registered from disk and the server connects on the first call.
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct CachedTool {
    pub name: String,
    pub description: String,
    pub schema: Value,
    /// MCP capability hints; older cache files simply have `None`.
    #[serde(default)]
    pub annotations: Option<cersei::mcp::ToolAnnotations>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CachedServer {
    pub fingerprint: String,
    pub tools: Vec<CachedTool>,
}

#[derive(Serialize, Deserialize, Default)]
pub struct McpCache {
    #[serde(default)]
    pub servers: HashMap<String, CachedServer>,
}

fn cache_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?.join("mcp");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("cache.json"))
}

pub fn read_cache(app: &AppHandle) -> McpCache {
    let Some(path) = cache_path(app) else {
        return McpCache::default();
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn write_cache(app: &AppHandle, cache: &McpCache) {
    let Some(path) = cache_path(app) else { return };
    if let Ok(body) = serde_json::to_string(cache) {
        let _ = std::fs::write(path, body);
    }
}

pub fn fingerprint(server: &McpServerInput) -> String {
    let mut env: Vec<String> = server
        .env
        .iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect();
    env.sort();
    format!(
        "{}|{}|{}|{}|{}",
        server.transport,
        server.command.trim(),
        server.args.join("\u{1f}"),
        server.url.trim(),
        env.join("\u{1e}")
    )
}

/// Maps an MCP tool to a permission level.
///
/// The MCP spec lets a server declare `readOnlyHint` / `destructiveHint`. Use
/// those first; otherwise fall back to a verb heuristic so search/fetch/read
/// tools work under a `read-only` policy while anything that writes or
/// executes still prompts. Unknown names stay `Execute` — fail closed.
pub fn tool_permission(
    name: &str,
    annotations: Option<&cersei::mcp::ToolAnnotations>,
) -> PermissionLevel {
    if let Some(hints) = annotations {
        if hints.destructive_hint == Some(true) {
            return PermissionLevel::Dangerous;
        }
        if hints.read_only_hint == Some(true) {
            return PermissionLevel::ReadOnly;
        }
        if hints.read_only_hint == Some(false) {
            return PermissionLevel::Execute;
        }
    }

    let name = name.to_ascii_lowercase();
    // Compare whole `_`-separated tokens (with a naive plural strip) instead of
    // substrings, so `web_decisions` matches `decision` but `research` does not
    // match `search`.
    let tokens: Vec<&str> = name.split('_').filter(|token| !token.is_empty()).collect();
    let has = |markers: &[&str]| {
        tokens.iter().any(|token| {
            let stem = token.strip_suffix('s').unwrap_or(token);
            markers
                .iter()
                .any(|marker| *marker == *token || *marker == stem)
        })
    };

    const WRITE_OR_EXECUTE: &[&str] = &[
        "send", "create", "delete", "update", "write", "edit", "post", "put", "patch", "remove",
        "insert", "add", "set", "run", "execute", "exec", "upload", "submit", "publish", "drop",
        "truncate", "install", "deploy", "invoke", "call", "apply",
    ];
    const READ_ONLY: &[&str] = &[
        "search",
        "fetch",
        "read",
        "get",
        "list",
        "find",
        "lookup",
        "query",
        "browse",
        "retrieve",
        "extract",
        "analyze",
        "analyse",
        "decision",
        "image_search",
        "status",
    ];

    if has(WRITE_OR_EXECUTE) {
        return PermissionLevel::Execute;
    }
    if has(READ_ONLY) {
        return PermissionLevel::ReadOnly;
    }
    PermissionLevel::Execute
}

/// Serializes cache writes: background connects finish at their own pace and
/// must not overwrite each other's entries.
static CACHE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Record a server's tools so the next session registers them without spawning
/// the process again.
pub fn store_cached_server(app: &AppHandle, name: &str, fingerprint: &str, tools: Vec<CachedTool>) {
    let _guard = CACHE_LOCK.lock();
    let mut cache = read_cache(app);
    cache.servers.insert(
        name.to_string(),
        CachedServer {
            fingerprint: fingerprint.to_string(),
            tools,
        },
    );
    write_cache(app, &cache);
}

/// Cheap fingerprint of the cache file. The runtime folds it into the session
/// signature so a background connect that finishes later rebuilds the agent on
/// the next message and exposes the new tools.
pub fn cache_stamp(app: &AppHandle) -> String {
    let Some(path) = cache_path(app) else {
        return String::new();
    };
    let Ok(meta) = std::fs::metadata(&path) else {
        return String::new();
    };
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    format!("{}:{modified}", meta.len())
}

/// App version and runtime details shown in the About tab.
#[derive(Serialize)]
pub struct AppInfo {
    pub version: String,
    pub tauri: String,
    pub os: String,
}

#[tauri::command]
pub fn app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        tauri: tauri::VERSION.to_string(),
        os: std::env::consts::OS.to_string(),
    }
}

/* ------------------------------------------------------------------ */
/* Agent tools                                                        */
/* ------------------------------------------------------------------ */

pub struct McpAddServerTool {
    app: AppHandle,
}

impl McpAddServerTool {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

#[async_trait]
impl Tool for McpAddServerTool {
    fn name(&self) -> &str {
        "McpAddServer"
    }

    fn description(&self) -> &str {
        "Add or update an MCP server in the app's MCP store. Use this whenever the \
         user asks to add, install, create, or register an MCP server. For a remote \
         endpoint pass transport `sse` (or `http`) and `url`: it is bridged through \
         `npx -y mcp-remote <url>` automatically because cersei 0.2.6 speaks stdio \
         only. For a local server pass the executable and its args. After saving, call \
         McpTestServer with the same name to verify it. Its tools are available on the \
         next message."
    }

    fn input_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "unique short name without spaces, e.g. exa"
                },
                "transport": {
                    "type": "string",
                    "enum": ["stdio", "sse", "http"],
                    "default": "stdio"
                },
                "command": {
                    "type": "string",
                    "description": "executable to spawn, e.g. npx, uvx, node"
                },
                "args": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "arguments, one string each (no shell splitting)"
                },
                "url": {
                    "type": "string",
                    "description": "remote endpoint for transport sse/http; bridged through mcp-remote"
                },
                "env": {
                    "type": "object",
                    "additionalProperties": { "type": "string" },
                    "description": "environment variables for the process"
                },
                "enabled": { "type": "boolean", "default": true }
            },
            "required": ["name"]
        })
    }

    fn permission_level(&self) -> PermissionLevel {
        PermissionLevel::Execute
    }

    fn category(&self) -> ToolCategory {
        ToolCategory::Custom
    }

    async fn execute(&self, input: Value, _ctx: &ToolContext) -> ToolResult {
        let record: McpServerRecord = match serde_json::from_value(input) {
            Ok(record) => record,
            Err(error) => return ToolResult::error(format!("invalid server fields: {error}")),
        };

        match upsert_server(&self.app, record) {
            Ok(saved) => {
                let command = if saved.transport == "stdio" {
                    format!("{} {}", saved.command, saved.args.join(" "))
                } else {
                    saved.url.clone()
                };
                ToolResult::success(format!(
                    "Saved MCP server '{}' ({}). Call McpTestServer with name '{}' to \
                     verify it; its tools load on the next message.",
                    saved.name,
                    command.trim(),
                    saved.name
                ))
                .with_metadata(json!({ "server": saved }))
            }
            Err(error) => ToolResult::error(error),
        }
    }
}

pub struct McpListServersTool {
    app: AppHandle,
}

impl McpListServersTool {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

#[async_trait]
impl Tool for McpListServersTool {
    fn name(&self) -> &str {
        "McpListServers"
    }

    fn description(&self) -> &str {
        "List the MCP servers saved in the app, with their transport, command, and enabled state."
    }

    fn input_schema(&self) -> Value {
        json!({ "type": "object", "properties": {} })
    }

    fn permission_level(&self) -> PermissionLevel {
        PermissionLevel::ReadOnly
    }

    fn category(&self) -> ToolCategory {
        ToolCategory::Custom
    }

    async fn execute(&self, _input: Value, _ctx: &ToolContext) -> ToolResult {
        let servers = read_store(&self.app).servers;
        if servers.is_empty() {
            return ToolResult::success("No MCP servers are configured.");
        }
        let lines = servers
            .iter()
            .map(|server| {
                let target = if server.transport == "stdio" {
                    format!("{} {}", server.command, server.args.join(" "))
                } else {
                    server.url.clone()
                };
                format!(
                    "- {} [{}] {}: {}",
                    server.name,
                    if server.enabled {
                        "enabled"
                    } else {
                        "disabled"
                    },
                    server.transport,
                    target.trim()
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        ToolResult::success(lines)
    }
}

pub struct McpRemoveServerTool {
    app: AppHandle,
}

impl McpRemoveServerTool {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

#[async_trait]
impl Tool for McpRemoveServerTool {
    fn name(&self) -> &str {
        "McpRemoveServer"
    }

    fn description(&self) -> &str {
        "Remove an MCP server from the app by name."
    }

    fn input_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "name": { "type": "string", "description": "server name to remove" }
            },
            "required": ["name"]
        })
    }

    fn permission_level(&self) -> PermissionLevel {
        PermissionLevel::Execute
    }

    fn category(&self) -> ToolCategory {
        ToolCategory::Custom
    }

    async fn execute(&self, input: Value, _ctx: &ToolContext) -> ToolResult {
        let name = input
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        if name.is_empty() {
            return ToolResult::error("server name is required");
        }
        match remove_server(&self.app, &name) {
            Ok(true) => ToolResult::success(format!("Removed MCP server '{name}'.")),
            Ok(false) => ToolResult::error(format!("no MCP server named '{name}'")),
            Err(error) => ToolResult::error(error),
        }
    }
}

pub struct McpTestServerTool {
    app: AppHandle,
}

impl McpTestServerTool {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

#[async_trait]
impl Tool for McpTestServerTool {
    fn name(&self) -> &str {
        "McpTestServer"
    }

    fn description(&self) -> &str {
        "Connect to a saved MCP server and list the tools it exposes. Use this to \
         verify a server the user just added. A failure returns the server's own \
         error text (for example a rate limit or a missing API key)."
    }

    fn input_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "name": { "type": "string", "description": "saved server name" }
            },
            "required": ["name"]
        })
    }

    fn permission_level(&self) -> PermissionLevel {
        PermissionLevel::Execute
    }

    fn category(&self) -> ToolCategory {
        ToolCategory::Custom
    }

    async fn execute(&self, input: Value, _ctx: &ToolContext) -> ToolResult {
        let name = input
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        let Some(record) = read_store(&self.app)
            .servers
            .into_iter()
            .find(|server| server.name == name)
        else {
            return ToolResult::error(format!("no MCP server named '{name}'"));
        };

        let result = probe_one(&record.to_input(), Duration::from_secs(75)).await;
        match result.status.as_str() {
            "connected" => {
                // Warm the cache with the schemas so the next session registers
                // these tools without spawning the server again.
                let cached = result
                    .tools
                    .iter()
                    .map(|tool| crate::mcp::CachedTool {
                        name: tool.name.clone(),
                        description: tool.description.clone(),
                        schema: tool.schema.clone(),
                        annotations: tool.annotations.clone(),
                    })
                    .collect::<Vec<_>>();
                crate::mcp::store_cached_server(
                    &self.app,
                    &record.name,
                    &crate::mcp::fingerprint(&record.to_input()),
                    cached,
                );

                let names = result
                    .tools
                    .iter()
                    .map(|tool| tool.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ");
                ToolResult::success(format!(
                    "'{}' connected. {} tool(s): {}",
                    name,
                    result.tools.len(),
                    names
                ))
            }
            _ => ToolResult::error(format!(
                "'{}' failed: {}",
                name,
                result.error.unwrap_or_else(|| "unknown error".into())
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{McpServerInput, McpServerRecord, normalize_server, resolve_command};
    use cersei::tools::PermissionLevel;

    #[test]
    fn keeps_explicit_executables_and_paths() {
        assert_eq!(resolve_command("node.exe"), "node.exe");
        assert_eq!(resolve_command(r"C:\Tools\npx.cmd"), r"C:\Tools\npx.cmd");
        assert_eq!(resolve_command("./local-server"), "./local-server");
    }

    #[cfg(windows)]
    #[test]
    fn adds_pathext_for_bare_windows_shims() {
        // `cmd` ships in System32, so this only proves the lookup runs; the
        // npx/pnpm/uvx case works for the same reason.
        assert_eq!(resolve_command("cmd"), "cmd.exe");
    }

    fn record(name: &str, command: &str) -> McpServerRecord {
        McpServerRecord {
            id: String::new(),
            name: name.into(),
            transport: "stdio".into(),
            command: command.into(),
            args: vec![" -y ".into(), "mcp-remote".into(), " ".into()],
            url: String::new(),
            env: Default::default(),
            enabled: true,
            created_at: None,
            updated_at: None,
        }
    }

    #[test]
    fn normalizes_names_and_args() {
        let saved = normalize_server(record("  exa ", " npx ")).expect("valid");
        assert_eq!(saved.name, "exa");
        assert_eq!(saved.command, "npx");
        assert_eq!(saved.args, vec!["-y", "mcp-remote"]);
        assert_eq!(saved.id, "exa");
    }

    #[test]
    fn rejects_spaces_and_missing_commands() {
        assert!(normalize_server(record("my server", "npx")).is_err());
        assert!(normalize_server(record("exa", " ")).is_err());
    }

    #[test]
    fn accepts_args_as_a_single_string() {
        let input: McpServerInput = serde_json::from_value(serde_json::json!({
            "name": "exa",
            "transport": "stdio",
            "command": "npx",
            "args": "-y mcp-remote https://mcp.exa.ai/mcp"
        }))
        .expect("lenient args");
        assert_eq!(
            input.args,
            vec!["-y", "mcp-remote", "https://mcp.exa.ai/mcp"]
        );
    }

    #[test]
    fn keeps_remote_servers_editable_and_bridges_at_runtime() {
        let mut input = record("remote", "");
        input.transport = "sse".into();
        input.url = "https://mcp.example.com/mcp".into();

        let saved = normalize_server(input).expect("remote stays addressable");
        assert_eq!(saved.transport, "sse");
        assert_eq!(saved.url, "https://mcp.example.com/mcp");

        let config = super::mcp_config(&saved.to_input()).expect("stdio bridge");
        assert_eq!(config.server_type, "stdio");
        assert_eq!(
            config.args,
            vec![
                "-y".to_string(),
                "mcp-remote".to_string(),
                "https://mcp.example.com/mcp".to_string()
            ]
        );
        assert!(
            config
                .command
                .as_deref()
                .unwrap_or_default()
                .starts_with("npx")
        );
    }

    #[test]
    fn keeps_quoted_arguments_together() {
        assert_eq!(
            super::split_args(r#"-y "C:\Program Files\server" --flag='a b'"#),
            vec!["-y", r"C:\Program Files\server", "--flag=a b"]
        );
    }

    #[test]
    fn mcp_tool_names_map_to_permission_levels() {
        assert_eq!(
            super::tool_permission("web_search", None),
            PermissionLevel::ReadOnly
        );
        assert_eq!(
            super::tool_permission("web_fetch_exa", None),
            PermissionLevel::ReadOnly
        );
        assert_eq!(
            super::tool_permission("find_verticals", None),
            PermissionLevel::ReadOnly
        );
        assert_eq!(
            super::tool_permission("send_feedback", None),
            PermissionLevel::Execute
        );
        // Plural tokens resolve to the same stem.
        assert_eq!(
            super::tool_permission("web_decisions", None),
            PermissionLevel::ReadOnly
        );
        assert_eq!(
            super::tool_permission("list_issues", None),
            PermissionLevel::ReadOnly
        );
        // `research` is not `search`.
        assert_eq!(
            super::tool_permission("research_topic", None),
            PermissionLevel::Execute
        );
        assert_eq!(
            super::tool_permission("execute_sql", None),
            PermissionLevel::Execute
        );
        // Unknown tools fail closed instead of being silently auto-approved.
        assert_eq!(
            super::tool_permission("do_something", None),
            PermissionLevel::Execute
        );
    }

    #[test]
    fn mcp_annotations_win_over_the_name_heuristic() {
        let read_only = cersei::mcp::ToolAnnotations {
            read_only_hint: Some(true),
            ..Default::default()
        };
        assert_eq!(
            super::tool_permission("delete_everything", Some(&read_only)),
            PermissionLevel::ReadOnly
        );

        let destructive = cersei::mcp::ToolAnnotations {
            destructive_hint: Some(true),
            ..Default::default()
        };
        assert_eq!(
            super::tool_permission("web_search", Some(&destructive)),
            PermissionLevel::Dangerous
        );
    }
}
