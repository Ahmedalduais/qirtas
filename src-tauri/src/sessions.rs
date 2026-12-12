//! Session catalogue over the JSONL transcripts written by `agent_runtime`.
//!
//! The runtime owns the store folder; these commands only read the files and
//! rewrite the metadata header for rename. Message bodies are never modified,
//! so a failed rename cannot damage a conversation.

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;

use cersei::types::{Message, Role};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::agent_runtime::AgentRuntime;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    /// User-chosen title, empty until renamed.
    pub title: String,
    pub provider: String,
    pub model: String,
    pub updated_at: u64,
    pub messages: u32,
    pub size: u64,
    /// First user line, shortened for the list.
    pub preview: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionMessage {
    /// `user` or `assistant`.
    pub role: String,
    pub text: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTranscript {
    pub id: String,
    pub title: String,
    pub provider: String,
    pub model: String,
    pub updated_at: u64,
    pub messages: Vec<SessionMessage>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionExport {
    pub filename: String,
    pub markdown: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Meta {
    provider: Option<String>,
    model: Option<String>,
    updated_at: Option<u64>,
    title: Option<String>,
}

fn read_meta(path: &Path) -> Meta {
    let Ok(file) = fs::File::open(path) else {
        return Meta::default();
    };
    // Only the header line matters; reading the whole transcript here made the
    // sessions list O(total history) for every row.
    let mut line = String::new();
    if BufReader::new(file).read_line(&mut line).is_err() {
        return Meta::default();
    }
    serde_json::from_str::<Meta>(&line).unwrap_or_default()
}

fn file_updated(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

fn read_messages(path: &Path) -> Vec<Message> {
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    text.lines()
        .skip(1)
        .filter_map(|line| serde_json::from_str::<Message>(line).ok())
        .collect()
}

fn flatten(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn shorten(flat: &str) -> String {
    let mut short: String = flat.chars().take(140).collect();
    if flat.chars().count() > 140 {
        short.push('…');
    }
    short
}

/// Counts messages and finds the first user line without building a `Message`
/// for every line, which is the slow part of listing a long transcript.
fn scan_summary(path: &Path) -> (u32, String) {
    let Ok(file) = fs::File::open(path) else {
        return (0, String::new());
    };
    let mut count = 0u32;
    let mut user_preview: Option<String> = None;
    let mut any_preview: Option<String> = None;

    for line in BufReader::new(file).lines().skip(1) {
        let Ok(line) = line else { continue };
        if line.trim().is_empty() {
            continue;
        }
        count += 1;
        if user_preview.is_some() {
            continue;
        }
        let Ok(message) = serde_json::from_str::<Message>(&line) else {
            continue;
        };
        let text = flatten(&message.get_all_text());
        if text.is_empty() {
            continue;
        }
        if any_preview.is_none() {
            any_preview = Some(text.clone());
        }
        if matches!(message.role, Role::User) {
            user_preview = Some(text);
        }
    }

    let preview = user_preview.or(any_preview).unwrap_or_default();
    (count, shorten(&preview))
}

fn summarize(path: &Path) -> Option<SessionSummary> {
    if !path.is_file() {
        return None;
    }
    let id = path.file_stem()?.to_string_lossy().to_string();
    if id.is_empty() {
        return None;
    }

    let meta = read_meta(path);
    let (messages, preview) = scan_summary(path);
    let size = fs::metadata(path).map(|value| value.len()).unwrap_or(0);

    Some(SessionSummary {
        id,
        title: meta.title.unwrap_or_default(),
        provider: meta.provider.unwrap_or_default(),
        model: meta.model.unwrap_or_default(),
        updated_at: meta.updated_at.unwrap_or_else(|| file_updated(path)),
        messages,
        size,
        preview,
    })
}

fn transcript(path: &Path, id: &str) -> Option<SessionTranscript> {
    if !path.is_file() {
        return None;
    }
    let meta = read_meta(path);
    let messages = read_messages(path)
        .into_iter()
        .filter_map(|message| {
            let role = match message.role {
                Role::User => "user",
                Role::Assistant => "assistant",
                // System prompts are runtime detail, not part of the history.
                Role::System => return None,
            };
            let text = message.get_all_text();
            if text.trim().is_empty() {
                return None;
            }
            Some(SessionMessage {
                role: role.into(),
                text,
            })
        })
        .collect();

    Some(SessionTranscript {
        id: id.to_string(),
        title: meta.title.unwrap_or_default(),
        provider: meta.provider.unwrap_or_default(),
        model: meta.model.unwrap_or_default(),
        updated_at: meta.updated_at.unwrap_or_else(|| file_updated(path)),
        messages,
    })
}

fn export_markdown(transcript: &SessionTranscript) -> String {
    let title = if transcript.title.trim().is_empty() {
        format!("Session {}", transcript.id)
    } else {
        transcript.title.clone()
    };

    let mut out = format!("# {title}\n\n");
    if !transcript.model.is_empty() || !transcript.provider.is_empty() {
        out.push_str(&format!(
            "`{}` · `{}`\n\n",
            transcript.provider, transcript.model
        ));
    }

    for message in &transcript.messages {
        let who = if message.role == "user" {
            "You"
        } else {
            "Qirtas"
        };
        out.push_str(&format!("**{who}**\n\n{}\n\n---\n\n", message.text.trim()));
    }

    out
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn sessions_list(state: State<'_, AgentRuntime>) -> Result<Vec<SessionSummary>, String> {
    let dir = state.sessions_dir().ok_or("sessions-unavailable")?;
    let Ok(read) = fs::read_dir(&dir) else {
        // A first launch has no folder yet; an empty list is the right answer.
        return Ok(Vec::new());
    };

    let mut sessions: Vec<SessionSummary> = read
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|value| value.to_str()) == Some("jsonl"))
        .filter_map(|path| summarize(&path))
        .collect();

    sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));
    Ok(sessions)
}

#[tauri::command]
pub fn sessions_read(
    state: State<'_, AgentRuntime>,
    session_id: String,
) -> Result<SessionTranscript, String> {
    let path = state
        .store_path_for(&session_id)
        .ok_or("sessions-unavailable")?;
    transcript(&path, &session_id).ok_or_else(|| "session-not-found".into())
}

#[tauri::command]
pub fn sessions_rename(
    state: State<'_, AgentRuntime>,
    session_id: String,
    title: String,
) -> Result<(), String> {
    let path = state
        .store_path_for(&session_id)
        .ok_or("sessions-unavailable")?;
    let text = fs::read_to_string(&path).map_err(|_| "session-not-found".to_string())?;

    let mut lines = text.lines();
    let header = lines.next().ok_or("session-not-found")?;
    let mut meta: serde_json::Value =
        serde_json::from_str(header).map_err(|_| "session-invalid".to_string())?;

    let trimmed = title.trim();
    let Some(object) = meta.as_object_mut() else {
        return Err("session-invalid".into());
    };
    if trimmed.is_empty() {
        object.remove("title");
    } else {
        object.insert(
            "title".into(),
            serde_json::Value::String(trimmed.to_string()),
        );
    }

    let mut out = String::new();
    out.push_str(&meta.to_string());
    out.push('\n');
    for line in lines {
        out.push_str(line);
        out.push('\n');
    }

    let temp = path.with_extension("jsonl.tmp");
    fs::write(&temp, out).map_err(|error| error.to_string())?;
    fs::rename(&temp, &path).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn sessions_delete(state: State<'_, AgentRuntime>, session_id: String) -> Result<bool, String> {
    let path = state
        .store_path_for(&session_id)
        .ok_or("sessions-unavailable")?;
    // Cancel a live agent before removing the file; otherwise the turn that is
    // finishing writes the transcript back and the deleted row reappears.
    state.discard_session(&session_id);
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        // `discard_session` may have removed it already, or the row was stale.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub fn sessions_export(
    state: State<'_, AgentRuntime>,
    session_id: String,
) -> Result<SessionExport, String> {
    let path = state
        .store_path_for(&session_id)
        .ok_or("sessions-unavailable")?;
    let transcript =
        transcript(&path, &session_id).ok_or_else(|| "session-not-found".to_string())?;

    Ok(SessionExport {
        filename: format!("{session_id}.md"),
        markdown: export_markdown(&transcript),
    })
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_file(name: &str) -> (PathBuf, PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("cersei-sessions-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{name}.jsonl"));
        (dir, path)
    }

    fn write_sample(path: &Path, title: Option<&str>) {
        let mut header = serde_json::json!({
            "kind": "meta",
            "provider": "google",
            "model": "gemini-test",
            "updatedAt": 1_700_000_000u64,
        });
        if let Some(title) = title {
            header["title"] = serde_json::Value::String(title.into());
        }

        let mut out = format!("{header}\n");
        for message in [
            Message::user("Fix the flaky auth test\nand the banner"),
            Message::assistant("On it."),
            Message::system("runtime detail"),
        ] {
            out.push_str(&serde_json::to_string(&message).unwrap());
            out.push('\n');
        }
        fs::write(path, out).unwrap();
    }

    #[test]
    fn summary_reads_meta_and_first_user_line() {
        let (dir, path) = temp_file("summary");
        write_sample(&path, Some("Auth fix"));

        let summary = summarize(&path).unwrap();
        assert_eq!(summary.id, "summary");
        assert_eq!(summary.title, "Auth fix");
        assert_eq!(summary.provider, "google");
        assert_eq!(summary.model, "gemini-test");
        assert_eq!(summary.updated_at, 1_700_000_000);
        // The system message is stored but still counted in the file.
        assert_eq!(summary.messages, 3);
        assert_eq!(summary.preview, "Fix the flaky auth test and the banner");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn transcript_skips_system_messages_and_exports_markdown() {
        let (dir, path) = temp_file("transcript");
        write_sample(&path, None);

        let read = transcript(&path, "transcript").unwrap();
        assert!(read.title.is_empty());
        assert_eq!(read.messages.len(), 2);
        assert_eq!(read.messages[0].role, "user");
        assert_eq!(read.messages[1].role, "assistant");

        let markdown = export_markdown(&read);
        assert!(markdown.starts_with("# Session transcript"));
        assert!(markdown.contains("**You**"));
        assert!(markdown.contains("**Qirtas**"));
        assert!(markdown.contains("On it."));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_file_has_no_summary() {
        let (dir, path) = temp_file("missing");
        assert!(summarize(&path).is_none());
        assert!(transcript(&path, "missing").is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
