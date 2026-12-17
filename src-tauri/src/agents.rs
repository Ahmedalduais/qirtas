//! Agent profiles: the single source of truth for what an agent is.
//!
//! Profiles live in `<app-data>/agents/<id>.json`. The built-in profiles are
//! compiled into the binary and are read-only; duplicating one creates a normal
//! user profile. Every write goes through [`validate_profile`] and is committed
//! with a temporary file + rename so a crash cannot leave half a profile behind.

use std::path::{Path, PathBuf};

use cersei::prelude::async_trait;
use cersei::tools::{PermissionLevel, Tool, ToolCategory, ToolContext, ToolResult};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::agent_runtime::{AgentWireEvent, EventSink};

pub const SCHEMA_VERSION: u32 = 1;
pub const GENERAL_ID: &str = "general";
pub const ARCHITECT_ID: &str = "architect";

/// Scope values for `skillsMode` / `mcpMode`.
pub const SCOPE_ALL: &str = "all";
pub const SCOPE_SELECTED: &str = "selected";

/// Wildcard accepted in `tools` for the main agent.
pub const ALL_TOOLS: &str = "*";

/// Tools that ship with cersei but have no working backend in this app yet.
///
/// They stay in [`TOOL_IDS`] so a specialised agent can select them, and so a
/// future release can add the missing infrastructure without a schema change.
/// The all-tools wildcard skips them: the main agent must never spend a turn
/// calling a stub.
pub const UNAVAILABLE_TOOL_IDS: &[&str] = &[
    // `EnterWorktree` creates a worktree but never moves the agent's working
    // directory, so the guard rejects the path and the model edits the user's
    // real checkout believing it is sandboxed. Needs a session-level root.
    "enterWorktree",
    "exitWorktree",
    // Scheduling is in-memory and dies with the process; no visible UI.
    "cronCreate",
    "cronList",
    "cronDelete",
    "remoteTrigger",
    // Rewrites the agent's own configuration mid-turn.
    "config",
    // Orphaned orchestration: no coordinator, no task queue in this app.
    "sendMessage",
    "taskCreate",
    "taskGet",
    "taskUpdate",
    "taskList",
    "taskStop",
    "taskOutput",
    // Belongs to the architect's approval flow, not to a coding agent.
    "proposeProfile",
];

/// Every tool id the app can run today.
pub fn working_tool_ids() -> Vec<String> {
    TOOL_IDS
        .iter()
        .filter(|id| !UNAVAILABLE_TOOL_IDS.contains(id))
        .map(|id| (*id).to_string())
        .collect()
}

/// Tool ids accepted in a profile. Mirrors `src/lib/agent-settings.ts` plus the
/// app-specific proposal tool.
pub const TOOL_IDS: &[&str] = &[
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
    "proposeProfile",
    "mcpAuthor",
];

pub const PERMISSION_POLICIES: &[&str] = &["ask", "read-only", "allow-all", "deny-all"];

const ARCHITECT_PROMPT: &str = include_str!("../builtin/prompts/architect.md");
const GENERAL_PROMPT: &str = include_str!("../builtin/prompts/general.md");

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfile {
    #[serde(default = "default_schema")]
    pub schema_version: u32,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub short: String,
    /// Set by the store, never trusted from an incoming profile.
    #[serde(default)]
    pub builtin: bool,
    /// True for the main agent: the app owns it and the settings dialog does
    /// not offer an edit form. Still listed so the picker can select it.
    #[serde(default)]
    pub managed: bool,
    #[serde(default)]
    pub system_prompt: String,
    /// `merge` (role prompt first, then the fixed contract) or `append` (base
    /// identity first, role prompt appended).
    #[serde(default = "default_prompt_mode")]
    pub prompt_mode: String,
    /// Concrete tool ids, or `["*"]` for every tool the app supports.
    #[serde(default)]
    pub tools: Vec<String>,
    /// `"all"` or `"selected"`. Profiles written before this field existed used
    /// an empty list to mean "all", so `"all"` is the on-load default.
    #[serde(default = "default_scope")]
    pub skills_mode: String,
    #[serde(default = "default_scope")]
    pub mcp_mode: String,
    #[serde(default = "default_policy")]
    pub permission_policy: String,
    #[serde(default = "default_max_turns")]
    pub max_turns: u32,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
    #[serde(default = "default_temperature")]
    pub temperature: f32,
    #[serde(default)]
    pub thinking_budget: u32,
    /// Named depth (`off`/`low`/`medium`/`high`/`max`); empty derives from
    /// `thinking_budget` for files written before levels existed.
    #[serde(default)]
    pub thinking_level: String,
    #[serde(default = "default_true")]
    pub auto_compact: bool,
    #[serde(default = "default_threshold")]
    pub compact_threshold: f64,
    /// Enabled MCP servers this agent may call. Only meaningful when
    /// `mcp_mode` is `"selected"`.
    #[serde(default)]
    pub mcp_servers: Vec<String>,
    /// Skills this agent may load. Only meaningful when `skills_mode` is
    /// `"selected"`.
    #[serde(default)]
    pub skills: Vec<String>,
    /// Memory backend this agent uses (`off`, `full`, `graph`, `flat`, `custom`).
    #[serde(default)]
    pub memory_backend: crate::agent_runtime::MemoryBackendConfig,
    /// Standing-instruction layers this agent reads. Empty means none.
    #[serde(default = "default_memory_layers")]
    pub memory_layers: Vec<String>,
    /// Provider kind this agent pins; empty means the global default.
    #[serde(default)]
    pub provider: String,
    /// Model id this agent pins; empty means the provider's default.
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub created_at: Option<u64>,
    #[serde(default)]
    pub updated_at: Option<u64>,
}

fn default_schema() -> u32 {
    SCHEMA_VERSION
}
fn default_policy() -> String {
    "ask".into()
}
fn default_prompt_mode() -> String {
    "merge".into()
}
fn default_max_turns() -> u32 {
    40
}
fn default_max_tokens() -> u32 {
    12_000
}
fn default_temperature() -> f32 {
    0.2
}
fn default_true() -> bool {
    true
}
fn default_threshold() -> f64 {
    0.8
}
fn default_scope() -> String {
    SCOPE_ALL.into()
}

fn default_memory_layers() -> Vec<String> {
    ["managed", "user", "project", "local", "agents", "memory"]
        .iter()
        .map(|layer| layer.to_string())
        .collect()
}

impl AgentProfile {
    fn general() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            id: GENERAL_ID.into(),
            name: "Qirtas General".into(),
            description: "General-purpose coding and research agent for the workspace.".into(),
            short: "CG".into(),
            builtin: true,
            managed: true,
            system_prompt: GENERAL_PROMPT.to_string(),
            prompt_mode: default_prompt_mode(),
            // Every tool the app can actually run. The wildcard is resolved at
            // load time, so a tool added to `TOOL_IDS` later joins the main
            // agent without editing this profile.
            tools: vec![ALL_TOOLS.to_string()],
            skills_mode: SCOPE_ALL.into(),
            mcp_mode: SCOPE_ALL.into(),
            permission_policy: "ask".into(),
            // 0 means "no fixed turn cap": the agent stops when the work is
            // done, like opencode, instead of at an arbitrary iteration count.
            max_turns: 0,
            // 8k output is accepted by every provider the app ships with; some
            // free routes reject 16k outright, which used to surface as a
            // failed turn instead of a truncated answer.
            max_tokens: 8_192,
            temperature: 0.2,
            // Always on and not editable (this profile is managed). `medium`
            // (4096) matches Gemini's default depth for 3.8-flash and stays
            // below `max_tokens`, which Anthropic requires.
            thinking_level: "medium".into(),
            thinking_budget: 4_096,
            auto_compact: true,
            compact_threshold: 0.8,
            mcp_servers: Vec::new(),
            skills: Vec::new(),
            memory_backend: Default::default(),
            memory_layers: default_memory_layers(),
            provider: String::new(),
            model: String::new(),
            created_at: None,
            updated_at: None,
        }
    }

    fn architect() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            id: ARCHITECT_ID.into(),
            name: "Qirtas Architect".into(),
            description: "Designs agents, skills, and MCP servers, then asks for approval.".into(),
            short: "AR".into(),
            builtin: true,
            managed: false,
            system_prompt: ARCHITECT_PROMPT.to_string(),
            prompt_mode: default_prompt_mode(),
            tools: vec![
                "read",
                "write",
                "edit",
                "multiEdit",
                "glob",
                "grep",
                "webFetch",
                "todoWrite",
                "askUser",
                "skill",
                "proposeProfile",
                "mcpAuthor",
            ]
            .into_iter()
            .map(str::to_string)
            .collect(),
            permission_policy: "ask".into(),
            max_turns: 40,
            max_tokens: 12_000,
            temperature: 0.2,
            thinking_level: "off".into(),
            thinking_budget: 0,
            auto_compact: true,
            compact_threshold: 0.8,
            skills_mode: SCOPE_ALL.into(),
            mcp_mode: SCOPE_ALL.into(),
            mcp_servers: Vec::new(),
            skills: Vec::new(),
            memory_backend: Default::default(),
            memory_layers: default_memory_layers(),
            provider: String::new(),
            model: String::new(),
            created_at: None,
            updated_at: None,
        }
    }
}

pub fn builtin_profiles() -> Vec<AgentProfile> {
    // `general` is first so `resolveProfile` treats it as the default agent.
    vec![AgentProfile::general(), AgentProfile::architect()]
}

pub fn is_builtin_id(id: &str) -> bool {
    id == GENERAL_ID || id == ARCHITECT_ID
}

pub fn profiles_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("agents"))
        .map_err(|error| format!("app data directory is unavailable: {error}"))
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

fn clean_names(values: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if trimmed.is_empty() || out.iter().any(|entry| entry == trimmed) {
            continue;
        }
        out.push(trimmed.to_string());
    }
    out
}

fn normalize_id(value: &str) -> Result<String, String> {
    let id = value.trim().to_ascii_lowercase();
    if id.is_empty() || id.len() > 64 {
        return Err("profile id must be 1–64 characters".into());
    }
    if !id.chars().all(|character| {
        character.is_ascii_lowercase()
            || character.is_ascii_digit()
            || character == '-'
            || character == '_'
    }) {
        return Err("profile id may only contain lowercase letters, digits, '-' and '_'".into());
    }
    Ok(id)
}

/// Validates and normalizes a profile coming from the UI or a proposal.
pub fn validate_profile(mut profile: AgentProfile) -> Result<AgentProfile, String> {
    profile.id = normalize_id(&profile.id)?;
    profile.name = profile.name.trim().to_string();
    if profile.name.is_empty() || profile.name.chars().count() > 80 {
        return Err("profile name must be 1–80 characters".into());
    }
    profile.description = profile.description.trim().to_string();
    if profile.description.chars().count() > 400 {
        return Err("profile description must be at most 400 characters".into());
    }
    profile.system_prompt = profile.system_prompt.trim().to_string();
    if profile.system_prompt.chars().count() > 65_536 {
        return Err("system prompt is too long (limit 65536 characters)".into());
    }

    let prompt_mode = profile.prompt_mode.trim().to_ascii_lowercase();
    profile.prompt_mode = match prompt_mode.as_str() {
        "" => default_prompt_mode(),
        "merge" | "append" | "replace" => prompt_mode,
        other => return Err(format!("unknown prompt mode '{other}'")),
    };

    // A stored profile owns a concrete list: expanding the wildcard here keeps
    // the file readable and stops a later app version from silently granting
    // tools the user never saw.
    if profile.tools.iter().any(|tool| tool.trim() == ALL_TOOLS) {
        profile.tools = working_tool_ids();
    }

    let mut tools: Vec<String> = Vec::new();
    for tool in profile.tools {
        let tool = tool.trim().to_string();
        if tool.is_empty() {
            continue;
        }
        if !TOOL_IDS.contains(&tool.as_str()) {
            return Err(format!("unknown tool '{tool}'"));
        }
        if !tools.contains(&tool) {
            tools.push(tool);
        }
    }
    if tools.is_empty() {
        return Err("select at least one tool".into());
    }
    profile.tools = tools;

    profile.skills_mode = normalize_scope(&profile.skills_mode)?;
    profile.mcp_mode = normalize_scope(&profile.mcp_mode)?;

    let memory_kind = profile.memory_backend.kind.trim().to_ascii_lowercase();
    profile.memory_backend.kind = match memory_kind.as_str() {
        "full" | "graph" | "flat" | "custom" => memory_kind,
        "" => "full".into(),
        other => return Err(format!("unknown memory backend '{other}'")),
    };
    profile.memory_backend.path = profile.memory_backend.path.trim().to_string();
    if matches!(profile.memory_backend.kind.as_str(), "full" | "graph")
        && profile.memory_backend.path.is_empty()
    {
        profile.memory_backend.path = crate::memory::DEFAULT_GRAPH_PATH.into();
    }

    let policy = profile.permission_policy.trim().to_ascii_lowercase();
    if !PERMISSION_POLICIES.contains(&policy.as_str()) {
        return Err(format!("unknown permission policy '{policy}'"));
    }
    profile.permission_policy = policy;

    profile.max_turns = profile.max_turns.clamp(0, 500);
    profile.max_tokens = profile.max_tokens.clamp(256, 500_000);
    profile.temperature = profile.temperature.clamp(0.0, 2.0);
    profile.thinking_budget = profile.thinking_budget.min(64_000);
    // Providers such as Anthropic reject `budget_tokens >= max_tokens` with a
    // 400, and reasoning needs at least 1024 tokens to be meaningful. Keep a
    // reply margin; below it, thinking is off rather than an invalid request.
    let thinking_ceiling = profile.max_tokens.saturating_sub(1024).min(64_000);
    profile.thinking_budget = profile.thinking_budget.min(thinking_ceiling);
    if profile.thinking_budget < 1024 {
        profile.thinking_budget = 0;
    }
    // Reconcile the named level with the budget. Files written before levels
    // existed carry an empty level and derive it; an explicit level with no
    // budget gains the level's budget; a stale "off" beside a real budget is
    // a legacy numeric profile, so the budget wins.
    let level = profile.thinking_level.trim().to_ascii_lowercase();
    let level_budget = match level.as_str() {
        "low" | "minimal" | "min" => 1024,
        "high" => 8192,
        "max" | "maximum" | "xhigh" => 32768,
        "medium" | "med" | "default" => 4096,
        _ => 0,
    };
    let valid_level = matches!(
        level.as_str(),
        "off"
            | "low"
            | "minimal"
            | "min"
            | "medium"
            | "med"
            | "default"
            | "high"
            | "max"
            | "maximum"
            | "xhigh"
    );
    if valid_level && level != "off" && profile.thinking_budget == 0 {
        profile.thinking_budget = level_budget.min(thinking_ceiling);
        if profile.thinking_budget < 1024 {
            profile.thinking_budget = 0;
        }
    }
    profile.thinking_level = if valid_level && !(level == "off" && profile.thinking_budget > 0) {
        // Normalise aliases onto the canonical names the UI uses.
        match level.as_str() {
            "minimal" | "min" => "low".to_string(),
            "med" | "default" => "medium".to_string(),
            "maximum" | "xhigh" => "max".to_string(),
            other => other.to_string(),
        }
    } else {
        match profile.thinking_budget {
            0 => "off",
            b if b <= 2048 => "low",
            b if b <= 6144 => "medium",
            b if b <= 16384 => "high",
            _ => "max",
        }
        .to_string()
    };
    profile.compact_threshold = profile.compact_threshold.clamp(0.4, 0.98);

    profile.mcp_servers = clean_names(profile.mcp_servers);
    profile.skills = clean_names(profile.skills);

    if profile.short.trim().is_empty() {
        let initials: String = profile
            .name
            .split_whitespace()
            .filter_map(|word| word.chars().next())
            .take(2)
            .collect();
        profile.short = initials.to_uppercase();
    } else {
        profile.short = profile
            .short
            .trim()
            .chars()
            .take(3)
            .collect::<String>()
            .to_uppercase();
    }
    profile.schema_version = SCHEMA_VERSION;
    profile.builtin = false;
    profile.managed = false;
    Ok(profile)
}

/// Normalizes a scope value; an absent field (legacy profile) means "all",
/// which is how empty lists behaved before scopes existed.
fn normalize_scope(value: &str) -> Result<String, String> {
    let value = value.trim().to_ascii_lowercase();
    match value.as_str() {
        "" => Ok(SCOPE_ALL.to_string()),
        SCOPE_ALL | SCOPE_SELECTED => Ok(value),
        other => Err(format!(
            "unknown scope '{other}' (use '{SCOPE_ALL}' or '{SCOPE_SELECTED}')"
        )),
    }
}

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

pub fn list_profiles(dir: &Path) -> Vec<AgentProfile> {
    let mut profiles = builtin_profiles();
    let mut seen: std::collections::HashSet<String> =
        profiles.iter().map(|profile| profile.id.clone()).collect();

    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("json") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let Ok(parsed) = serde_json::from_str::<AgentProfile>(&text) else {
                continue;
            };
            let Ok(profile) = validate_profile(parsed) else {
                continue;
            };
            if seen.insert(profile.id.clone()) {
                profiles.push(profile);
            }
        }
    }

    profiles.sort_by(|left, right| {
        right
            .builtin
            .cmp(&left.builtin)
            // General is the default agent, regardless of alphabetical order.
            .then_with(|| (left.id != GENERAL_ID).cmp(&(right.id != GENERAL_ID)))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    profiles
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub fn save_profile(dir: &Path, input: AgentProfile) -> Result<AgentProfile, String> {
    let mut profile = validate_profile(input)?;
    if is_builtin_id(&profile.id) {
        return Err("built-in profiles are read-only; duplicate it first".into());
    }

    std::fs::create_dir_all(dir)
        .map_err(|error| format!("cannot create agents folder: {error}"))?;
    let path = dir.join(format!("{}.json", profile.id));

    if let Ok(text) = std::fs::read_to_string(&path)
        && let Ok(existing) = serde_json::from_str::<AgentProfile>(&text)
    {
        profile.created_at = existing.created_at;
    }
    if profile.created_at.is_none() {
        profile.created_at = Some(now_ms());
    }
    profile.updated_at = Some(now_ms());

    let serialized = serde_json::to_string_pretty(&profile)
        .map_err(|error| format!("cannot serialize profile: {error}"))?;
    let temp = dir.join(format!(".{}.json.tmp", profile.id));
    std::fs::write(&temp, serialized).map_err(|error| format!("cannot write profile: {error}"))?;
    std::fs::rename(&temp, &path).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        format!("cannot commit profile: {error}")
    })?;
    Ok(profile)
}

pub fn delete_profile(dir: &Path, id: &str) -> Result<(), String> {
    let id = normalize_id(id)?;
    if is_builtin_id(&id) {
        return Err("built-in profiles cannot be deleted".into());
    }
    let path = dir.join(format!("{id}.json"));
    if !path.is_file() {
        return Err("profile not found".into());
    }
    std::fs::remove_file(&path).map_err(|error| format!("cannot delete profile: {error}"))
}

pub fn read_profile(dir: &Path, id: &str) -> Option<AgentProfile> {
    let id = normalize_id(id).ok()?;
    let text = std::fs::read_to_string(dir.join(format!("{id}.json"))).ok()?;
    let parsed = serde_json::from_str::<AgentProfile>(&text).ok()?;
    validate_profile(parsed).ok()
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn agents_list(app: AppHandle) -> Vec<AgentProfile> {
    let Ok(dir) = profiles_dir(&app) else {
        return builtin_profiles();
    };
    list_profiles(&dir)
}

#[tauri::command]
pub fn agents_save(app: AppHandle, profile: AgentProfile) -> Result<AgentProfile, String> {
    let dir = profiles_dir(&app)?;
    save_profile(&dir, profile)
}

#[tauri::command]
pub fn agents_delete(app: AppHandle, id: String) -> Result<(), String> {
    let dir = profiles_dir(&app)?;
    delete_profile(&dir, &id)
}

/* ------------------------------------------------------------------ */
/* Proposal tool                                                       */
/* ------------------------------------------------------------------ */

/// Adds a profile proposal to the agent's tool set. The tool validates the
/// profile and emits `profileProposal`; the UI reviews it and calls
/// `agents_save` only after the user approves.
pub struct ProposeProfileTool {
    app: AppHandle,
    sink: EventSink,
}

impl ProposeProfileTool {
    pub fn new(app: AppHandle, sink: EventSink) -> Self {
        Self { app, sink }
    }
}

#[async_trait]
impl Tool for ProposeProfileTool {
    fn name(&self) -> &str {
        "ProposeAgentProfile"
    }

    fn description(&self) -> &str {
        "Propose a new agent profile or an edit to an existing user profile. \
         The app shows the proposal to the user; nothing is saved until they approve it."
    }

    fn input_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "id": { "type": "string", "description": "lowercase kebab-case id, unique" },
                "name": { "type": "string" },
                "description": { "type": "string" },
                "short": { "type": "string", "description": "1-3 character badge" },
                "systemPrompt": { "type": "string" },
                "promptMode": { "type": "string", "enum": ["merge", "append"] },
                "tools": { "type": "array", "items": { "type": "string" } },
                "permissionPolicy": { "type": "string", "enum": ["ask", "read-only", "allow-all", "deny-all"] },
                "maxTurns": { "type": "integer", "minimum": 0, "description": "0 means unlimited" },
                "maxTokens": { "type": "integer" },
                "temperature": { "type": "number" },
                "thinkingBudget": { "type": "integer" },
                "autoCompact": { "type": "boolean" },
                "compactThreshold": { "type": "number" }
            },
            "required": ["id", "name", "systemPrompt", "tools"]
        })
    }

    fn permission_level(&self) -> PermissionLevel {
        PermissionLevel::Write
    }

    fn category(&self) -> ToolCategory {
        ToolCategory::Custom
    }

    async fn execute(&self, input: Value, _ctx: &ToolContext) -> ToolResult {
        let draft = input.get("profile").cloned().unwrap_or(input);
        let profile: AgentProfile = match serde_json::from_value(draft) {
            Ok(profile) => profile,
            Err(error) => {
                return ToolResult::error(format!("invalid profile fields: {error}"));
            }
        };
        let profile = match validate_profile(profile) {
            Ok(profile) => profile,
            Err(error) => return ToolResult::error(error),
        };

        let dir = match profiles_dir(&self.app) {
            Ok(dir) => dir,
            Err(error) => return ToolResult::error(error),
        };
        let existing = read_profile(&dir, &profile.id);
        let action = if is_builtin_id(&profile.id) {
            "builtin"
        } else if existing.is_some() {
            "update"
        } else {
            "create"
        };

        let mut warnings = Vec::new();
        if profile.permission_policy == "allow-all" {
            warnings.push("allow-all bypasses approval for every tool".to_string());
        }
        if profile
            .tools
            .iter()
            .any(|tool| tool == "bash" || tool == "powershell")
        {
            warnings.push("includes shell execution".to_string());
        }
        if profile
            .tools
            .iter()
            .any(|tool| tool == "write" || tool == "edit")
        {
            warnings.push("can modify files".to_string());
        }
        if is_builtin_id(&profile.id) {
            warnings.push("built-in id is reserved; the user must duplicate it".to_string());
        }
        if profile.max_turns > 80 {
            warnings.push("maxTurns above 80 can be expensive".to_string());
        }

        self.sink.emit(AgentWireEvent::ProfileProposal {
            profile: serde_json::to_value(&profile).unwrap_or(Value::Null),
            existing: existing
                .as_ref()
                .and_then(|value| serde_json::to_value(value).ok()),
            action: action.into(),
            warnings: warnings.clone(),
        });

        ToolResult::success(format!(
            "Proposal for '{}' ({}) sent to the user. Nothing was saved. \
             Wait for the user's decision, then summarize the trade-offs.",
            profile.name, action
        ))
        .with_metadata(json!({
            "profile": profile,
            "action": action,
            "warnings": warnings,
        }))
    }
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "cersei-agents-{label}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn custom() -> AgentProfile {
        let mut profile = AgentProfile::architect();
        profile.id = "reviewer".into();
        profile.name = "Reviewer".into();
        profile.tools = vec!["read".into(), "grep".into()];
        profile
    }

    #[test]
    fn general_is_the_default_builtin() {
        let profiles = builtin_profiles();
        assert_eq!(profiles[0].id, GENERAL_ID);
        assert!(profiles[0].managed);
        assert!(profiles.iter().any(|profile| profile.id == ARCHITECT_ID));
        // The main agent carries the wildcard, not a frozen list.
        assert_eq!(profiles[0].tools, vec![ALL_TOOLS.to_string()]);
        assert_eq!(profiles[0].skills_mode, SCOPE_ALL);
        assert_eq!(profiles[0].mcp_mode, SCOPE_ALL);
    }

    #[test]
    fn general_always_has_thinking_enabled() {
        let general = &builtin_profiles()[0];
        // The profile is managed and hidden from the settings UI, so its budget
        // is the only thing that keeps thinking on for the default agent.
        assert!(general.managed);
        assert_eq!(general.thinking_budget, 4_096);
        // Anthropic rejects `budget_tokens >= max_tokens`.
        assert!(general.thinking_budget < general.max_tokens);
    }

    #[test]
    fn thinking_budget_is_kept_below_max_tokens() {
        let mut profile = custom();
        profile.max_tokens = 12_000;
        profile.thinking_budget = 64_000;
        let saved = validate_profile(profile).unwrap();
        assert_eq!(saved.thinking_budget, 10_976);
        assert!(saved.thinking_budget < saved.max_tokens);

        // Too little room for reasoning: turn it off instead of sending an
        // invalid Anthropic request.
        let mut small = custom();
        small.max_tokens = 1_500;
        small.thinking_budget = 8_192;
        let saved = validate_profile(small).unwrap();
        assert_eq!(saved.thinking_budget, 0);
    }

    #[test]
    fn wildcard_expands_to_the_working_set() {
        let mut profile = custom();
        profile.tools = vec![ALL_TOOLS.into()];
        profile.skills_mode = SCOPE_SELECTED.into();
        profile.mcp_mode = SCOPE_SELECTED.into();
        let saved = validate_profile(profile).unwrap();

        assert!(saved.tools.iter().any(|tool| tool == "read"));
        assert!(saved.tools.iter().any(|tool| tool == "mcpAuthor"));
        assert!(saved.tools.iter().any(|tool| tool == "toolSearch"));
        // Tools with no backend in this app stay out of the main agent but stay
        // selectable in the schema.
        for unavailable in UNAVAILABLE_TOOL_IDS {
            assert!(!saved.tools.iter().any(|tool| tool == unavailable));
            assert!(TOOL_IDS.contains(unavailable));
        }
        assert_eq!(saved.skills_mode, SCOPE_SELECTED);
        assert_eq!(saved.mcp_mode, SCOPE_SELECTED);
        assert!(!saved.managed);
    }

    #[test]
    fn legacy_profiles_keep_empty_meaning_everything() {
        let raw = serde_json::json!({
            "id": "legacy",
            "name": "Legacy",
            "tools": ["read"],
            "skills": [],
            "mcpServers": []
        });
        let profile: AgentProfile = serde_json::from_value(raw).unwrap();
        // No `skillsMode` field on disk: an empty list meant "all" before
        // scopes existed, and must keep meaning that.
        assert_eq!(profile.skills_mode, SCOPE_ALL);
        assert_eq!(profile.mcp_mode, SCOPE_ALL);

        let mut explicit = custom();
        explicit.skills_mode = "everything".into();
        assert!(validate_profile(explicit).is_err());
    }

    #[test]
    fn builtins_are_read_only() {
        let dir = temp_dir("builtin");
        let mut profile = custom();
        profile.id = ARCHITECT_ID.into();
        assert!(save_profile(&dir, profile).is_err());
        assert!(delete_profile(&dir, ARCHITECT_ID).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn normalizes_prompt_mode() {
        let mut profile = custom();
        profile.prompt_mode = "APPEND".into();
        assert_eq!(validate_profile(profile).unwrap().prompt_mode, "append");

        let mut profile = custom();
        profile.prompt_mode = String::new();
        assert_eq!(validate_profile(profile).unwrap().prompt_mode, "merge");

        let mut profile = custom();
        profile.prompt_mode = "replace".into();
        assert_eq!(validate_profile(profile).unwrap().prompt_mode, "replace");

        let mut profile = custom();
        profile.prompt_mode = "REPLACE".into();
        assert_eq!(validate_profile(profile).unwrap().prompt_mode, "replace");

        let mut profile = custom();
        profile.prompt_mode = "overwrite".into();
        assert!(validate_profile(profile).is_err());
    }

    #[test]
    fn validates_ids_and_tools() {
        let mut profile = custom();
        profile.id = "../escape".into();
        assert!(validate_profile(profile).is_err());

        let mut profile = custom();
        profile.tools = vec!["not-a-tool".into()];
        assert!(validate_profile(profile).is_err());

        let mut profile = custom();
        profile.permission_policy = "yolo".into();
        assert!(validate_profile(profile).is_err());
    }

    #[test]
    fn saves_lists_and_deletes() {
        let dir = temp_dir("roundtrip");
        let saved = save_profile(&dir, custom()).unwrap();
        assert_eq!(saved.id, "reviewer");
        assert!(saved.created_at.is_some());

        let listed = list_profiles(&dir);
        assert!(listed.iter().any(|profile| profile.id == ARCHITECT_ID));
        assert!(listed.iter().any(|profile| profile.id == "reviewer"));

        delete_profile(&dir, "reviewer").unwrap();
        assert!(
            !list_profiles(&dir)
                .iter()
                .any(|profile| profile.id == "reviewer")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn normalizes_limits_and_tools() {
        let mut profile = custom();
        profile.tools = vec!["read".into(), "read".into()];
        profile.max_turns = 10_000;
        profile.temperature = 9.0;
        profile.short = String::new();
        let profile = validate_profile(profile).unwrap();
        assert_eq!(profile.tools, vec!["read"]);
        assert_eq!(profile.max_turns, 500);
        assert_eq!(profile.temperature, 2.0);
        assert_eq!(profile.short, "R");
    }
}
