//! Automatic memory for a workspace, in the three tiers `cersei-memory`
//! documents:
//!
//! 1. **Graph** (`MemoryManager::with_graph`) — a Grafeo `.grafeo` database.
//! 2. **Flat files** (`memdir`) — `~/.claude/projects/<project>/memory/*.md`
//!    with YAML frontmatter plus the `MEMORY.md` index.
//! 3. **Instructions** (`claudemd`) — the managed/user/project/local hierarchy
//!    and `AGENTS.md`, injected by `system_prompt`.
//!
//! Session transcripts are the fourth storage the crate offers
//! (`JsonlMemory`/`MemoryManager` sessions); the runtime already writes its own
//! append-only JSONL, so they are not duplicated here.
//!
//! The *backend* is selectable per agent — full manager, graph only, flat files
//! only, or flat files at a custom directory. `recall()` checks the graph first
//! and falls back to text matching over the flat files. After every completed
//! turn this module extracts durable statements, writes them to the graph and
//! to a Markdown file, rebuilds `MEMORY.md`, and runs the consolidation gates
//! (24 hours + 5 sessions + a one-hour lock).

use cersei_memory::manager::MemoryManager;
use cersei_memory::memdir::{self, MemoryType};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Grafeo takes an exclusive file lock, and two turns can finish at the same
/// time. Every open is serialised inside this process so concurrent sessions
/// queue instead of failing with "database file is locked".
static MEMORY_LOCK: Mutex<()> = Mutex::new(());

/// The memory backend chosen for an agent.
///
/// These are the four options `cersei-memory` documents:
/// - `full`   — `MemoryManager` (graph + flat files + CLAUDE.md)
/// - `graph`  — `GraphMemory` only
/// - `flat`   — flat files (`MEMORY.md` + topic files) only
/// - `custom` — flat files under a directory you choose (`with_memory_dir`)
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MemoryKind {
    /// Memory is fully disabled: nothing is recalled and nothing is written.
    Off,
    Full,
    Graph,
    Flat,
    Custom,
}

impl MemoryKind {
    pub fn parse(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "off" | "none" | "disabled" => Self::Off,
            "graph" => Self::Graph,
            "flat" => Self::Flat,
            "custom" => Self::Custom,
            _ => Self::Full,
        }
    }
}

/// A workspace memory session: graph + flat files + index.
pub struct MemoryStore {
    manager: MemoryManager,
    kind: MemoryKind,
}

/// One durable statement extracted from a turn.
struct Candidate {
    text: String,
    memory_type: MemoryType,
    confidence: f32,
    topic: String,
}

/// Persistent state for the consolidation gates.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DreamState {
    #[serde(default)]
    last_session: String,
    #[serde(default)]
    sessions_since_consolidation: u32,
    #[serde(default)]
    last_consolidation: u64,
    #[serde(default)]
    lock_until: u64,
}

const HOUR: u64 = 60 * 60;
const CONSOLIDATION_INTERVAL: u64 = 24 * HOUR;
const CONSOLIDATION_SESSIONS: u32 = 5;
const LOCK_TTL: u64 = HOUR;
const MAX_CANDIDATES: usize = 4;
const MAX_MEMORY_TEXT: usize = 280;
const MAX_NOTE_TEXT: usize = 400;
const MAX_RECALL_TERMS: usize = 8;
/// Grafeo's single-file container, relative to the workspace root.
pub const DEFAULT_GRAPH_PATH: &str = ".qirtas/memory.grafeo";

/// Recall notes for `query`, graph first and flat files second.
///
/// This is the entry point the runtime uses before a turn: it opens the store,
/// queries it, and drops the Grafeo handle again so the file is never held
/// across an await point.
pub fn recall(
    workspace: Option<&Path>,
    kind: MemoryKind,
    path: Option<&str>,
    query: &str,
    limit: usize,
) -> Vec<String> {
    let _guard = MEMORY_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    match MemoryStore::open(workspace, kind, path) {
        Ok(Some(store)) => store.recall(query, limit),
        Ok(None) => Vec::new(),
        Err(error) => {
            eprintln!("memory: {error}");
            Vec::new()
        }
    }
}

/// Records a completed turn. Failures are reported but never fail the turn.
pub fn record(
    workspace: Option<&Path>,
    kind: MemoryKind,
    path: Option<&str>,
    session_id: &str,
    prompt: &str,
    reply: &str,
    tool_calls: u32,
) -> Result<usize, String> {
    let _guard = MEMORY_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    match MemoryStore::open(workspace, kind, path)? {
        Some(store) => store.record_turn(session_id, prompt, reply, tool_calls),
        None => Ok(0),
    }
}

impl MemoryStore {
    /// Opens the manager for `workspace` with the chosen backend.
    ///
    /// `full` and `graph` need a graph path; `flat` and `custom` never open a
    /// graph. A missing workspace means there is nowhere to persist.
    pub fn open(
        workspace: Option<&Path>,
        kind: MemoryKind,
        path: Option<&str>,
    ) -> Result<Option<Self>, String> {
        if kind == MemoryKind::Off {
            return Ok(None);
        }
        let Some(root) = workspace else {
            return Ok(None);
        };
        let configured = path.map(str::trim).filter(|value| !value.is_empty());

        if kind == MemoryKind::Custom {
            let dir = configured
                .map(PathBuf::from)
                .unwrap_or_else(|| memdir::auto_memory_path(root));
            let dir = if dir.is_absolute() {
                dir
            } else {
                root.join(dir)
            };
            let manager = MemoryManager::new(root).with_memory_dir(dir);
            memdir::ensure_memory_dir_exists(manager.memory_dir());
            return Ok(Some(Self { manager, kind }));
        }

        let graph_path = match kind {
            MemoryKind::Full => configured.map(|value| resolve_graph_path(root, value)),
            MemoryKind::Graph => Some(resolve_graph_path(
                root,
                configured.unwrap_or(DEFAULT_GRAPH_PATH),
            )),
            _ => None,
        };
        let mut graph = None;
        if let Some(path) = graph_path {
            let prepared = path
                .parent()
                .map_or(Ok(()), |parent| std::fs::create_dir_all(parent));
            match prepared {
                Ok(()) => match MemoryManager::new(root).with_graph(&path) {
                    Ok(with_graph) => graph = Some(with_graph),
                    Err(error) => {
                        // A broken graph must not take the flat tier down too.
                        eprintln!("memory: grafeo open: {error}; continuing without the graph");
                    }
                },
                Err(error) => {
                    eprintln!("memory: memory folder: {error}; continuing without the graph");
                }
            }
        }
        let manager = graph.unwrap_or_else(|| MemoryManager::new(root));

        // The flat tier must exist before the first scan or index write.
        memdir::ensure_memory_dir_exists(manager.memory_dir());

        Ok(Some(Self { manager, kind }))
    }

    /// Graph-first, flat-file fallback recall.
    ///
    /// The library matches a query as a substring, so a whole chat prompt
    /// rarely matches a stored note. We try the prompt itself first and then
    /// its keywords, stopping once `limit` distinct notes are found.
    pub fn recall(&self, query: &str, limit: usize) -> Vec<String> {
        let query = query.trim();
        if query.is_empty() || limit == 0 {
            return Vec::new();
        }

        let mut terms = Vec::with_capacity(MAX_RECALL_TERMS + 1);
        let full = one_line(query, 160);
        if !full.is_empty() {
            terms.push(full);
        }
        terms.extend(keywords(query));

        let mut seen = HashSet::new();
        let mut notes = Vec::new();
        for term in terms {
            if notes.len() >= limit {
                break;
            }
            for value in self.manager.recall(&term, limit) {
                let note = one_line(&unquote(&value), MAX_NOTE_TEXT);
                if note.is_empty() {
                    continue;
                }
                if seen.insert(normalize(&note)) {
                    notes.push(note);
                    if notes.len() >= limit {
                        break;
                    }
                }
            }
        }
        notes
    }

    /// The directory holding the flat memory files and `MEMORY.md`.
    #[cfg(test)]
    pub fn memory_dir(&self) -> &Path {
        self.manager.memory_dir()
    }

    /// Stores one completed turn and returns how many new memories were saved.
    ///
    /// A compact summary of the request also goes into the graph as
    /// low-confidence project context, so the next session can recall what was
    /// being worked on even when the turn contains no durable statement.
    pub fn record_turn(
        &self,
        session_id: &str,
        prompt: &str,
        reply: &str,
        tool_calls: u32,
    ) -> Result<usize, String> {
        let candidates = extract_candidates(prompt, reply);
        let known: HashSet<String> = candidates
            .iter()
            .map(|candidate| normalize(&candidate.text))
            .collect();

        if let Some(summary) = turn_summary(prompt).filter(|text| !known.contains(&normalize(text)))
        {
            let duplicate = self
                .manager
                .recall(&summary, 1)
                .iter()
                .any(|value| normalize(&unquote(value)) == normalize(&summary));
            if !duplicate {
                let _ = self
                    .manager
                    .store_memory(&summary, MemoryType::Project, 0.35);
            }
        }

        let writes_flat = self.kind != MemoryKind::Graph;

        let mut existing = self.existing_contents();
        let mut written = 0;
        for candidate in candidates {
            let key = normalize(&candidate.text);
            if key.is_empty() || !existing.insert(key) {
                continue;
            }

            if let Some(id) = self.manager.store_memory(
                &candidate.text,
                candidate.memory_type,
                candidate.confidence,
            ) {
                let _ = self.manager.tag_memory(&id, &candidate.topic);
            }
            if writes_flat {
                self.write_flat(&candidate)?;
            }
            written += 1;
        }

        if written > 0 && writes_flat {
            self.rebuild_index()?;
        }

        // Graph-only agents have no flat directory to gate or index.
        if writes_flat {
            self.after_turn(session_id, tool_calls)?;
        }
        Ok(written)
    }

    /// Normalised content of every existing flat memory, used for dedupe.
    fn existing_contents(&self) -> HashSet<String> {
        let mut seen = HashSet::new();
        for meta in self.manager.scan() {
            if let Some(file) = memdir::load_memory_file(&meta.path) {
                let key = normalize(&file.content);
                if !key.is_empty() {
                    seen.insert(key);
                }
            }
        }
        seen
    }

    /// Writes one Markdown file in the memdir format.
    fn write_flat(&self, candidate: &Candidate) -> Result<(), String> {
        let dir = self.manager.memory_dir();
        memdir::ensure_memory_dir_exists(dir);

        let slug = slugify(&candidate.text);
        let mut path = dir.join(format!("{slug}.md"));
        let mut suffix = 2;
        while path.exists() {
            if let Some(file) = memdir::load_memory_file(&path)
                && normalize(&file.content) == normalize(&candidate.text)
            {
                return Ok(());
            }
            path = dir.join(format!("{slug}-{suffix}.md"));
            suffix += 1;
            if suffix > 50 {
                return Err("too many memories with the same title".into());
            }
        }

        let name = one_line(&candidate.text, 72);
        let description = one_line(&candidate.text, 140);
        let body = format!(
            "---\nname: {name}\ndescription: {description}\ntype: {}\n---\n\n{}\n",
            type_name(candidate.memory_type),
            candidate.text
        );
        std::fs::write(&path, body).map_err(|error| format!("memory write: {error}"))
    }

    /// Rebuilds `MEMORY.md` from the flat files, newest first.
    fn rebuild_index(&self) -> Result<(), String> {
        let metas = self.manager.scan();
        let mut lines = vec!["# Memory".to_string(), String::new()];

        for meta in metas.iter().take(199) {
            let name = meta
                .name
                .clone()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| meta.filename.clone());
            let description = meta
                .description
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| meta.memory_type.map(type_name).unwrap_or("reference"));
            lines.push(format!("- [{name}]({}) — {description}", meta.filename));
        }

        let mut content = lines.join("\n");
        if content.len() > 24_000 {
            let mut end = 24_000;
            while end > 0 && !content.is_char_boundary(end) {
                end -= 1;
            }
            content.truncate(end);
            content.push_str("\n\n<!-- MEMORY.md truncated -->\n");
        }

        std::fs::write(self.manager.memory_dir().join("MEMORY.md"), content)
            .map_err(|error| format!("memory index: {error}"))
    }

    /// Runs the AutoDream-style gates (24 hours, 5 sessions, one-hour lock).
    /// The crate does not ship this module, so this is the app-side equivalent.
    fn after_turn(&self, session_id: &str, _tool_calls: u32) -> Result<(), String> {
        let state_path = self.manager.memory_dir().join(".state.json");
        let mut state = read_state(&state_path);

        if state.last_session != session_id {
            state.last_session = session_id.to_string();
            state.sessions_since_consolidation += 1;
        }

        let now = now_secs();
        if state.last_consolidation == 0 {
            // First run: start the 24-hour window instead of consolidating
            // immediately on a half-built directory.
            state.last_consolidation = now;
            state.sessions_since_consolidation = 0;
            return write_state(&state_path, &state);
        }

        if state.lock_until > now {
            return write_state(&state_path, &state);
        }

        let due = now.saturating_sub(state.last_consolidation) >= CONSOLIDATION_INTERVAL
            && state.sessions_since_consolidation >= CONSOLIDATION_SESSIONS;
        if !due {
            return write_state(&state_path, &state);
        }

        // Hold the lock while the (synchronous) pass runs so a second process
        // skips it. A crash expires the lock after an hour.
        state.lock_until = now + LOCK_TTL;
        write_state(&state_path, &state)?;

        self.consolidate()?;

        state.last_consolidation = now;
        state.sessions_since_consolidation = 0;
        state.lock_until = 0;
        write_state(&state_path, &state)
    }

    /// Deduplicates flat files and refreshes the index.
    ///
    /// `cersei-memory` 0.2.6 has no AutoDream/session-extraction module, so the
    /// app implements the gates and a deterministic pass: newest copy wins and
    /// exact duplicates are removed. There is no LLM rewrite step.
    fn consolidate(&self) -> Result<(), String> {
        let mut seen = HashSet::new();
        for meta in self.manager.scan() {
            let Some(file) = memdir::load_memory_file(&meta.path) else {
                continue;
            };
            let key = normalize(&file.content);
            if key.is_empty() {
                continue;
            }
            if !seen.insert(key) {
                let _ = std::fs::remove_file(&meta.path);
            }
        }
        self.rebuild_index()
    }
}

fn resolve_graph_path(root: &Path, configured: &str) -> PathBuf {
    let mut path = PathBuf::from(configured);
    if !path.is_absolute() {
        path = root.join(path);
    }
    if path.extension().and_then(|ext| ext.to_str()) != Some("grafeo") {
        path.set_extension("grafeo");
    }
    path
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0)
}

fn read_state(path: &Path) -> DreamState {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_state(path: &Path, state: &DreamState) -> Result<(), String> {
    let text =
        serde_json::to_string_pretty(state).map_err(|error| format!("memory state: {error}"))?;
    std::fs::write(path, text).map_err(|error| format!("memory state: {error}"))
}

fn type_name(memory_type: MemoryType) -> &'static str {
    match memory_type {
        MemoryType::User => "user",
        MemoryType::Feedback => "feedback",
        MemoryType::Project => "project",
        MemoryType::Reference => "reference",
    }
}

fn unquote(value: &str) -> String {
    if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
        if let Ok(text) = serde_json::from_str::<String>(value) {
            return text;
        }
    }
    value.to_string()
}

fn normalize(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn one_line(value: &str, max: usize) -> String {
    let flat = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let flat = flat.replace(['\n', '\r'], " ").replace('"', " ");
    let mut short: String = flat.chars().take(max).collect();
    if flat.chars().count() > max {
        short.push('…');
    }
    short
}

/// Words worth querying the graph and the flat files with. The library matches
/// substrings, so short, common words produce noise; they are dropped.
fn keywords(text: &str) -> Vec<String> {
    const STOPWORDS: &[&str] = &[
        "the", "and", "for", "with", "that", "this", "from", "into", "your", "you", "are", "was",
        "were", "have", "has", "had", "will", "would", "can", "could", "should", "please", "make",
        "need", "want", "about", "there", "here", "what", "when", "where", "which", "how", "why",
        "all", "any", "but", "not", "use", "using", "add", "fix", "get", "set", "run", "just",
        "also", "then", "than", "does", "did", "its", "our", "their", "them", "they", "she", "him",
        "her", "one", "في", "من", "على", "إلى", "الى", "عن", "مع", "هذا", "هذه", "ذلك", "التي",
        "الذي", "كان", "كانت", "هل", "أن", "ان", "أو", "او", "ثم", "كل", "بعد", "قبل", "عند",
        "لكن", "حتى", "ما", "لا", "هو", "هي", "علي", "لك",
    ];

    let mut seen = HashSet::new();
    let mut words = Vec::new();
    for word in text.split(|ch: char| !ch.is_alphanumeric()) {
        let word = word.to_lowercase();
        if word.chars().count() < 3 || STOPWORDS.contains(&word.as_str()) {
            continue;
        }
        if seen.insert(word.clone()) {
            words.push(word);
            if words.len() >= MAX_RECALL_TERMS {
                break;
            }
        }
    }
    words
}

/// One compact line describing what the turn asked for.
fn turn_summary(prompt: &str) -> Option<String> {
    let first = sentences(prompt)
        .into_iter()
        .map(|(text, _)| text)
        .find(|text| text.chars().count() >= 12)?;
    Some(one_line(&first, MAX_MEMORY_TEXT))
}

fn slugify(value: &str) -> String {
    let mut slug = String::new();
    for ch in value.chars() {
        if ch.is_alphanumeric() {
            for lower in ch.to_lowercase() {
                slug.push(lower);
            }
        } else if ch.is_whitespace() || ch == '-' || ch == '_' {
            if !slug.ends_with('-') {
                slug.push('-');
            }
        }
        if slug.chars().count() >= 48 {
            break;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        "memory".into()
    } else {
        slug
    }
}

/// Splits a block into sentence-like units without pulling in a parser.
/// The boolean marks a question so callers can skip it.
fn sentences(text: &str) -> Vec<(String, bool)> {
    let mut parts = Vec::new();
    let mut current = String::new();

    let mut push = |current: &mut String, question: bool| {
        let clean = current
            .trim()
            .trim_matches(|ch: char| matches!(ch, '-' | '*' | '•' | '"' | '\''))
            .trim()
            .to_string();
        if clean.chars().count() >= 10 {
            parts.push((clean, question));
        }
        current.clear();
    };

    for ch in text.chars() {
        match ch {
            '.' | '!' | '\n' => push(&mut current, false),
            '?' | '؟' => push(&mut current, true),
            _ => current.push(ch),
        }
    }
    push(&mut current, false);
    parts
}

fn contains_any(text: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| text.contains(needle))
}

const USER_MARKERS: &[&str] = &[
    "i prefer",
    "i like",
    "i want",
    "preference",
    "أفضل",
    "أفضّل",
    "يفضل",
    "أحب",
    "أرغب",
];

const FEEDBACK_MARKERS: &[&str] = &[
    "always",
    "never",
    "do not",
    "don't",
    "avoid",
    "must not",
    "دائماً",
    "أبداً",
    "لا تستخدم",
    "لا تفعل",
    "تجنب",
    "يجب ألا",
];

const DECISION_MARKERS: &[&str] = &[
    "decided",
    "we chose",
    "let's use",
    "going with",
    "اخترنا",
    "قررنا",
    "سنستخدم",
    "القرار",
];

const CONSTRAINT_MARKERS: &[&str] = &[
    "must",
    "required",
    "only use",
    "should",
    "يجب",
    "مطلوب",
    "فقط",
    "شرط",
];

const PROJECT_MARKERS: &[&str] = &[
    "uses",
    "is built with",
    "depends on",
    "the project",
    "يستخدم",
    "مبني على",
    "يعتمد على",
    "المشروع",
];

const EXPLICIT_MARKERS: &[&str] = &["remember", "تذكر", "احفظ", "احتفظ"];

/// Extracts durable statements. User prompts are the main source; the
/// assistant contributes only decisions and constraints it stated as final.
fn extract_candidates(prompt: &str, reply: &str) -> Vec<Candidate> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();

    for (text, question) in sentences(prompt) {
        if question {
            continue;
        }
        if let Some(candidate) = classify(&text, true) {
            let key = normalize(&candidate.text);
            if seen.insert(key) {
                found.push(candidate);
            }
        }
    }

    for (text, question) in sentences(reply) {
        if question {
            continue;
        }
        if let Some(candidate) = classify(&text, false) {
            let key = normalize(&candidate.text);
            if seen.insert(key) {
                found.push(candidate);
            }
        }
    }

    found.truncate(MAX_CANDIDATES);
    found
}

fn classify(text: &str, from_user: bool) -> Option<Candidate> {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() < 12
        || clean.chars().count() > MAX_MEMORY_TEXT * 2
        || clean.contains("```")
        || clean.contains('{')
        || clean.contains('}')
        || clean.ends_with('?')
        || clean.ends_with('؟')
    {
        return None;
    }

    let lower = clean.to_lowercase();
    let explicit = contains_any(&lower, EXPLICIT_MARKERS);

    let (memory_type, base_confidence) = if contains_any(&lower, FEEDBACK_MARKERS) {
        (MemoryType::Feedback, 0.85)
    } else if from_user && contains_any(&lower, USER_MARKERS) {
        (MemoryType::User, 0.85)
    } else if contains_any(&lower, DECISION_MARKERS) {
        (MemoryType::Project, 0.75)
    } else if contains_any(&lower, CONSTRAINT_MARKERS) {
        (MemoryType::Feedback, 0.75)
    } else if contains_any(&lower, PROJECT_MARKERS) {
        (MemoryType::Project, 0.7)
    } else if explicit {
        (MemoryType::Reference, 0.7)
    } else {
        return None;
    };

    // The assistant often repeats the request; only keep its final decisions.
    if !from_user && !explicit && !contains_any(&lower, DECISION_MARKERS) {
        return None;
    }

    let mut text = clean;
    if text.chars().count() > MAX_MEMORY_TEXT {
        let mut end = MAX_MEMORY_TEXT;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }

    Some(Candidate {
        text,
        memory_type,
        confidence: if explicit { 0.95 } else { base_confidence },
        topic: topic_of(&lower),
    })
}

fn topic_of(lower: &str) -> String {
    const TOPICS: &[(&str, &str)] = &[
        ("rust", "rust"),
        ("typescript", "typescript"),
        ("javascript", "javascript"),
        ("python", "python"),
        ("react", "react"),
        ("tauri", "tauri"),
        ("test", "testing"),
        ("build", "build"),
        ("ui", "ui"),
        ("memory", "memory"),
        ("ذاكرة", "memory"),
        ("واجهة", "ui"),
        ("اختبار", "testing"),
        ("بناء", "build"),
    ];
    TOPICS
        .iter()
        .find(|(needle, _)| lower.contains(needle))
        .map(|(_, topic)| (*topic).to_string())
        .unwrap_or_else(|| "general".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("cersei-memory-{label}-{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Removes the temporary workspace and the flat-file directory the manager
    /// derives from it, so tests leave no folders in the user's home.
    fn cleanup(dir: &Path, memory_dir: &Path) {
        let _ = std::fs::remove_dir_all(dir);
        if let Some(project) = memory_dir.parent() {
            let _ = std::fs::remove_dir_all(project);
        }
    }

    #[test]
    fn extracts_preferences_and_decisions() {
        let candidates = extract_candidates(
            "I prefer tabs over spaces. Always run pnpm test before finishing. \
             Remember: the API uses REST with JSON.",
            "We decided to keep the existing folder layout.",
        );

        assert!(candidates.iter().any(|item| item.text.contains("tabs")));
        assert!(
            candidates
                .iter()
                .any(|item| item.text.contains("pnpm test"))
        );
        assert!(candidates.iter().any(|item| item.text.contains("REST")));
        assert!(
            candidates
                .iter()
                .any(|item| item.text.contains("folder layout"))
        );
        assert!(candidates.len() <= MAX_CANDIDATES);
    }

    #[test]
    fn ignores_questions_and_code() {
        let candidates = extract_candidates(
            "Should we always use tabs?",
            "```rust\nfn main() { println!(\"must\"); }\n```",
        );
        assert!(candidates.is_empty());
    }

    #[test]
    fn keywords_drop_stopwords_and_short_words() {
        let words = keywords("Please fix the memory settings in the app");
        assert!(words.contains(&"memory".to_string()));
        assert!(words.contains(&"settings".to_string()));
        assert!(!words.contains(&"the".to_string()));
        assert!(!words.contains(&"in".to_string()));
    }

    #[test]
    fn off_discards_every_memory_layer() {
        assert!(matches!(MemoryKind::parse("off"), MemoryKind::Off));
        assert!(matches!(MemoryKind::parse("none"), MemoryKind::Off));
        let dir = temp_dir("off");
        let store = MemoryStore::open(Some(&dir), MemoryKind::Off, None).unwrap();
        assert!(store.is_none());
        // Nothing may be created when memory is off.
        assert!(!dir.join("memory").exists());
    }

    #[test]
    fn persists_flat_files_and_index_without_graph() {
        let dir = temp_dir("flat");
        let store = MemoryStore::open(Some(&dir), MemoryKind::Flat, None)
            .unwrap()
            .unwrap();
        let memory_dir = store.memory_dir().to_path_buf();
        let saved = store
            .record_turn(
                "session-1",
                "I prefer tabs over spaces. Always run pnpm test.",
                "Noted.",
                0,
            )
            .unwrap();
        assert!(saved >= 2);

        let index = std::fs::read_to_string(memory_dir.join("MEMORY.md")).unwrap();
        assert!(index.contains("pnpm test"));
        assert!(index.contains("tabs"));
        assert!(index.contains("](") && index.contains(" — "));

        // This is exactly what `system_prompt` injects for the `memory` layer.
        let injected = memdir::build_memory_prompt_content(&memory_dir);
        assert!(injected.contains("pnpm test"));

        let files = memdir::scan_memory_dir(&memory_dir);
        assert!(files.len() >= 2);

        let recalled = store.recall("pnpm test", 5);
        assert!(recalled.iter().any(|text| text.contains("pnpm test")));

        drop(store);
        cleanup(&dir, &memory_dir);
    }

    #[test]
    fn writes_a_grafeo_file_and_recalls_it() {
        let dir = temp_dir("graph");
        let graph = ".qirtas/memory.grafeo";
        let memory_dir;
        {
            let store = MemoryStore::open(Some(&dir), MemoryKind::Full, Some(graph))
                .unwrap()
                .unwrap();
            memory_dir = store.memory_dir().to_path_buf();
            store
                .record_turn(
                    "session-1",
                    "Remember: the API uses REST with JSON.",
                    "Understood.",
                    2,
                )
                .unwrap();
        }

        let path = dir.join(graph);
        assert!(path.is_file(), "the Grafeo container must exist");
        assert!(
            std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > 0,
            "the Grafeo container must not be empty"
        );
        assert_eq!(
            path.extension().and_then(|ext| ext.to_str()),
            Some("grafeo")
        );

        // Reopen after the first handle is dropped to prove the data survived.
        let recalled = {
            let reopened = MemoryStore::open(Some(&dir), MemoryKind::Full, Some(graph))
                .unwrap()
                .unwrap();
            reopened.recall("REST", 5)
        };
        assert!(recalled.iter().any(|text| text.contains("REST")));

        cleanup(&dir, &memory_dir);
    }

    #[test]
    fn recalls_by_keyword_from_a_long_prompt() {
        let dir = temp_dir("recall");
        let graph = ".qirtas/memory.grafeo";
        let memory_dir;
        {
            let store = MemoryStore::open(Some(&dir), MemoryKind::Full, Some(graph))
                .unwrap()
                .unwrap();
            memory_dir = store.memory_dir().to_path_buf();
            store
                .record_turn("session-1", "Always run pnpm test before finishing.", "", 0)
                .unwrap();
        }

        // The full prompt is not a substring of the stored note; the keyword
        // pass is what has to find it.
        let query = "Could you help me refactor the sidebar so the pnpm workflow is faster?";
        let recalled = {
            let reopened = MemoryStore::open(Some(&dir), MemoryKind::Full, Some(graph))
                .unwrap()
                .unwrap();
            reopened.recall(query, 5)
        };
        assert!(
            recalled.iter().any(|text| text.contains("pnpm test")),
            "keyword recall missed the stored note: {recalled:?}"
        );

        cleanup(&dir, &memory_dir);
    }

    #[test]
    fn stores_a_turn_summary_when_there_is_no_rule() {
        let dir = temp_dir("summary");
        let graph = ".qirtas/memory.grafeo";
        let memory_dir;
        {
            let store = MemoryStore::open(Some(&dir), MemoryKind::Full, Some(graph))
                .unwrap()
                .unwrap();
            memory_dir = store.memory_dir().to_path_buf();
            let saved = store
                .record_turn(
                    "session-1",
                    "Please refactor the settings panel layout so it is easier to scan.",
                    "Done.",
                    1,
                )
                .unwrap();
            assert_eq!(saved, 0, "no durable rule should be extracted");
        }

        let recalled = {
            let reopened = MemoryStore::open(Some(&dir), MemoryKind::Full, Some(graph))
                .unwrap()
                .unwrap();
            reopened.recall("settings panel", 5)
        };
        assert!(
            recalled.iter().any(|text| text.contains("settings panel")),
            "the turn summary was not recalled: {recalled:?}"
        );

        cleanup(&dir, &memory_dir);
    }

    #[test]
    fn does_not_duplicate_the_same_turn() {
        let dir = temp_dir("dedupe");
        let store = MemoryStore::open(Some(&dir), MemoryKind::Flat, None)
            .unwrap()
            .unwrap();
        let memory_dir = store.memory_dir().to_path_buf();
        let prompt = "Always run pnpm test before finishing.";
        let first = store.record_turn("s1", prompt, "", 0).unwrap();
        let second = store.record_turn("s1", prompt, "", 0).unwrap();

        assert!(first >= 1);
        assert_eq!(second, 0);
        let files = memdir::scan_memory_dir(&memory_dir);
        assert_eq!(files.len(), first);

        drop(store);
        cleanup(&dir, &memory_dir);
    }

    #[test]
    fn consolidation_starts_the_window_on_first_run() {
        let dir = temp_dir("gates");
        let store = MemoryStore::open(Some(&dir), MemoryKind::Flat, None)
            .unwrap()
            .unwrap();
        let memory_dir = store.memory_dir().to_path_buf();
        store.record_turn("s1", "I prefer tabs.", "", 0).unwrap();

        let state = read_state(&memory_dir.join(".state.json"));
        assert!(state.last_consolidation > 0);
        assert_eq!(state.sessions_since_consolidation, 0);
        assert_eq!(state.lock_until, 0);

        drop(store);
        cleanup(&dir, &memory_dir);
    }

    #[test]
    fn graph_backend_keeps_notes_out_of_flat_files() {
        let dir = temp_dir("graph-only");
        let graph = ".qirtas/memory.grafeo";
        let memory_dir;
        {
            let store = MemoryStore::open(Some(&dir), MemoryKind::Graph, Some(graph))
                .unwrap()
                .unwrap();
            memory_dir = store.memory_dir().to_path_buf();
            store
                .record_turn("s1", "Always run pnpm test before finishing.", "", 0)
                .unwrap();
        }

        assert!(
            dir.join(graph).is_file(),
            "the graph backend must write .grafeo"
        );
        assert!(
            memdir::scan_memory_dir(&memory_dir).is_empty(),
            "graph-only agents must not write flat notes"
        );

        cleanup(&dir, &memory_dir);
    }

    #[test]
    fn custom_backend_writes_to_the_chosen_directory() {
        let dir = temp_dir("custom");
        let custom = dir.join("notes");
        let store = MemoryStore::open(
            Some(&dir),
            MemoryKind::Custom,
            Some(custom.to_str().unwrap()),
        )
        .unwrap()
        .unwrap();

        assert_eq!(store.memory_dir(), custom.as_path());
        store.record_turn("s1", "I prefer tabs.", "", 0).unwrap();
        assert!(custom.join("MEMORY.md").is_file());

        drop(store);
        cleanup(&dir, &custom);
    }
}
