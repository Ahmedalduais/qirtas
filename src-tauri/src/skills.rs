//! Discovers Claude-style skills (`<root>/<name>/SKILL.md`) on disk.
//!
//! The UI lists them, lets the user enable/disable them and preview the
//! instructions. Execution happens inside the agent runtime later.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Bundled documentation skills. They are written into the app data folder and
/// refreshed on launch, so they always match the running build.
const BUILTIN_SKILLS: &[(&str, &str)] = &[
    (
        "cersei-architecture",
        include_str!("../builtin/skills/cersei-architecture/SKILL.md"),
    ),
    (
        "cersei-agent-design",
        include_str!("../builtin/skills/cersei-agent-design/SKILL.md"),
    ),
    (
        "cersei-skill-author",
        include_str!("../builtin/skills/cersei-skill-author/SKILL.md"),
    ),
    (
        "cersei-mcp-author",
        include_str!("../builtin/skills/cersei-mcp-author/SKILL.md"),
    ),
    (
        "cersei-tools-prompts",
        include_str!("../builtin/skills/cersei-tools-prompts/SKILL.md"),
    ),
    (
        "cersei-runtime-app",
        include_str!("../builtin/skills/cersei-runtime-app/SKILL.md"),
    ),
];

pub fn builtin_skills_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("cersei").join("skills"))
        .map_err(|error| format!("app data directory is unavailable: {error}"))
}

/// Copies the compiled skills to disk. Existing files are only replaced when the
/// bundled text changed, so a read-only refresh cannot loop on every launch.
pub fn seed_builtin_skills(app: &AppHandle) {
    let Ok(root) = builtin_skills_root(app) else {
        return;
    };
    for (name, content) in BUILTIN_SKILLS {
        let dir = root.join(name);
        if std::fs::create_dir_all(&dir).is_err() {
            continue;
        }
        let path = dir.join("SKILL.md");
        let current = std::fs::read_to_string(&path).ok();
        if current.as_deref() != Some(*content) {
            let _ = std::fs::write(path, content);
        }
    }
}

#[derive(Clone, Serialize)]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    pub path: String,
    pub source: String,
}

#[tauri::command]
pub fn skills_list(
    app: AppHandle,
    workspace: Option<String>,
    roots: Vec<String>,
) -> Vec<SkillInfo> {
    let mut scan_roots: Vec<(PathBuf, String)> = Vec::new();

    if let Some(workspace) = workspace
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let workspace = expand_home(workspace);
        scan_roots.push((workspace.join(".claude").join("skills"), "workspace".into()));
        scan_roots.push((workspace.join(".agents").join("skills"), "workspace".into()));
        scan_roots.push((workspace.join("skills"), "workspace".into()));
    }

    if let Some(home) = home_dir() {
        scan_roots.push((home.join(".claude").join("skills"), "user".into()));
        scan_roots.push((home.join(".claude").join("commands"), "user".into()));
    }

    for root in roots {
        let trimmed = root.trim();
        if trimmed.is_empty() {
            continue;
        }
        scan_roots.push((expand_home(trimmed), "custom".into()));
    }

    // Built-ins come last: a workspace skill with the same name wins.
    if let Ok(root) = builtin_skills_root(&app) {
        scan_roots.push((root, "builtin".into()));
    }

    let mut found: Vec<SkillInfo> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for (root, source) in scan_roots {
        collect(&root, &source, &mut found, &mut seen);
    }

    found.sort_by_key(|skill| skill.name.to_lowercase());
    found
}

fn collect(dir: &Path, source: &str, found: &mut Vec<SkillInfo>, seen: &mut HashSet<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let manifest = path.join("SKILL.md");
            if manifest.is_file() {
                if let Some(skill) = parse_skill(&manifest, source, &path)
                    && seen.insert(skill.name.to_lowercase())
                {
                    found.push(skill);
                }
            } else {
                // One nested level is common (`skills/authoring/foo/SKILL.md`).
                collect(&path, source, found, seen);
            }
        } else if path.extension().and_then(|value| value.to_str()) == Some("md")
            && let Some(skill) = parse_skill(&path, source, dir)
            && seen.insert(skill.name.to_lowercase())
        {
            found.push(skill);
        }
    }
}

fn parse_skill(path: &Path, source: &str, fallback_dir: &Path) -> Option<SkillInfo> {
    let text = std::fs::read_to_string(path).ok()?;
    let mut name = String::new();
    let mut description = String::new();

    let mut lines = text.lines();
    if lines.next().map(str::trim) == Some("---") {
        for line in lines.by_ref() {
            let line = line.trim();
            if line == "---" {
                break;
            }
            if let Some(value) = line.strip_prefix("name:") {
                name = unquote(value);
            } else if let Some(value) = line.strip_prefix("description:") {
                description = unquote(value);
            }
        }
    }

    if name.is_empty() {
        name = path
            .file_stem()
            .or_else(|| fallback_dir.file_name())
            .and_then(|value| value.to_str())
            .unwrap_or("skill")
            .to_string();
    }

    if description.is_empty() {
        description = text
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && *line != "---" && !line.contains(':'))
            .unwrap_or("")
            .chars()
            .take(180)
            .collect();
    }

    Some(SkillInfo {
        name,
        description,
        path: path.display().to_string(),
        source: source.to_string(),
    })
}

fn unquote(value: &str) -> String {
    value
        .trim()
        .trim_matches(|character| character == '"' || character == '\'')
        .to_string()
}

pub(crate) fn expand_home(input: &str) -> PathBuf {
    if let Some(rest) = input
        .strip_prefix("~/")
        .or_else(|| input.strip_prefix("~\\"))
        && let Some(home) = home_dir()
    {
        return home.join(rest);
    }
    if input == "~"
        && let Some(home) = home_dir()
    {
        return home;
    }
    PathBuf::from(input)
}

pub(crate) fn home_dir() -> Option<PathBuf> {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(key)
        .map(PathBuf::from)
        .filter(|path| path.is_dir())
}
