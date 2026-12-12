//! File edit tool with input repair and better failure diagnostics.
//!
//! `Edit` usually fails for one of three reasons:
//!
//! 1. the model copied the `Read` output including its `   123\t` line-number
//!    prefix, so the text does not exist verbatim in the file;
//! 2. the model sent literal escape sequences (`\n`, `\t`) instead of real
//!    newlines/tabs;
//! 3. the file changed since the model's last read and the snippet is stale.
//!
//! The inner `cersei-tools` editor already tolerates indentation and whitespace
//! drift. This wrapper repairs (1) and (2) before delegating, and when the edit
//! still fails it appends the closest matching line so the model can correct
//! itself instead of repeating the same call.

use std::collections::HashSet;

use cersei::prelude::async_trait;
use cersei::tools::file_edit::FileEditTool;
use cersei::tools::{PermissionLevel, Tool, ToolCategory, ToolContext, ToolResult};
use serde_json::Value;

const OLD_KEYS: &[&str] = &["old_string", "oldString", "old_str", "old", "search"];
const NEW_KEYS: &[&str] = &["new_string", "newString", "new_str", "new", "replace"];

pub struct TolerantEditTool {
    inner: FileEditTool,
}

impl TolerantEditTool {
    pub fn new() -> Self {
        Self {
            inner: FileEditTool,
        }
    }
}

impl Default for TolerantEditTool {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl Tool for TolerantEditTool {
    fn name(&self) -> &str {
        self.inner.name()
    }

    fn description(&self) -> &str {
        self.inner.description()
    }

    fn input_schema(&self) -> Value {
        self.inner.input_schema()
    }

    fn permission_level(&self) -> PermissionLevel {
        self.inner.permission_level()
    }

    fn category(&self) -> ToolCategory {
        self.inner.category()
    }

    async fn execute(&self, mut input: Value, ctx: &ToolContext) -> ToolResult {
        let Some(old_key) = first_string(&input, OLD_KEYS).map(|(key, _)| key) else {
            return self.inner.execute(input, ctx).await;
        };
        let Some((_, original_old)) = first_string(&input, OLD_KEYS) else {
            return self.inner.execute(input, ctx).await;
        };
        let original_new = first_string(&input, NEW_KEYS).map(|(_, value)| value);

        let mut variants: Vec<(String, String)> = Vec::new();
        variants.push((
            original_old.clone(),
            original_new.clone().unwrap_or_default(),
        ));
        if let Some(cleaned) = clean_old_string(&original_old) {
            if cleaned != original_old {
                variants.push((cleaned, original_new.clone().unwrap_or_default()));
            }
        }
        if let Some(unescaped) = unescape_literals(&original_old) {
            if unescaped != original_old {
                variants.push((
                    unescaped,
                    original_new
                        .as_deref()
                        .and_then(unescape_literals)
                        .unwrap_or_else(|| original_new.clone().unwrap_or_default()),
                ));
            }
        }

        let mut last_error: Option<ToolResult> = None;
        for (old, new) in variants {
            set_string(&mut input, &old_key, old);
            if let Some((new_key, _)) = first_string(&input, NEW_KEYS) {
                set_string(&mut input, &new_key, new);
            }
            let result = self.inner.execute(input.clone(), ctx).await;
            if !result.is_error {
                return result;
            }
            if !is_not_found(&result.content) {
                return result;
            }
            last_error = Some(result);
        }

        let mut result = last_error.unwrap_or_else(|| {
            ToolResult::error("old_string not found and no replacement was attempted.")
        });
        if let Some(hint) = diagnostic_hint(&input, &original_old) {
            result.content.push_str("\n\n");
            result.content.push_str(&hint);
        }
        result
    }
}

fn first_string(input: &Value, keys: &[&str]) -> Option<(String, String)> {
    let record = input.as_object()?;
    for key in keys {
        match record.get(*key) {
            Some(Value::String(value)) => return Some(((*key).to_string(), value.clone())),
            Some(Value::Number(value)) => return Some(((*key).to_string(), value.to_string())),
            Some(Value::Bool(value)) => return Some(((*key).to_string(), value.to_string())),
            _ => {}
        }
    }
    None
}

fn set_string(input: &mut Value, key: &str, value: String) {
    if let Some(record) = input.as_object_mut() {
        record.insert(key.to_string(), Value::String(value));
    }
}

fn is_not_found(content: &str) -> bool {
    let lower = content.to_ascii_lowercase();
    lower.contains("old_string not found") || lower.contains("old text not found")
}

/// Repairs the two common copy-paste mistakes without touching a correct value.
fn clean_old_string(old: &str) -> Option<String> {
    let mut current = old.to_string();

    if let Some(without_fence) = strip_code_fence(&current) {
        current = without_fence;
    }

    if let Some(without_numbers) = strip_line_numbers(&current) {
        current = without_numbers;
    }

    (current != old).then_some(current)
}

/// Removes a surrounding Markdown fence the model may have copied with a block.
fn strip_code_fence(text: &str) -> Option<String> {
    let mut lines: Vec<&str> = text.split('\n').collect();
    let first = lines.iter().position(|line| !line.trim().is_empty())?;
    let last = lines.iter().rposition(|line| !line.trim().is_empty())?;
    if first >= last {
        return None;
    }
    if !lines[first].trim().starts_with("```") || lines[last].trim() != "```" {
        return None;
    }
    lines.remove(last);
    lines.remove(first);
    Some(lines.join("\n"))
}

/// `Read` returns `cat -n` style rows (`   123\tcode`). A model that copies one
/// of those rows sends a prefix that exists nowhere in the file.
fn strip_line_numbers(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.split('\n').collect();
    let non_empty = lines.iter().filter(|line| !line.trim().is_empty()).count();
    if non_empty < 2 {
        return None;
    }

    let mut prefixed = 0usize;
    let stripped: Vec<&str> = lines
        .iter()
        .map(|line| {
            if line.trim().is_empty() {
                *line
            } else if let Some(rest) = strip_line_number(line) {
                prefixed += 1;
                rest
            } else {
                *line
            }
        })
        .collect();

    // Do not touch a block that only accidentally starts with a number.
    if prefixed == 0 || prefixed * 100 < non_empty * 80 {
        return None;
    }

    let result = stripped.join("\n");
    (result != text).then_some(result)
}

fn strip_line_number(line: &str) -> Option<&str> {
    let bytes = line.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() && (bytes[index] == b' ' || bytes[index] == b'\t') {
        index += 1;
    }
    let digits_start = index;
    while index < bytes.len() && bytes[index].is_ascii_digit() {
        index += 1;
    }
    if index == digits_start || index >= bytes.len() {
        return None;
    }
    let rest = match bytes[index] {
        b'\t' => &line[index + 1..],
        b'|' | b':' => line[index + 1..]
            .strip_prefix(' ')
            .unwrap_or(&line[index + 1..]),
        _ => return None,
    };
    Some(rest)
}

/// Turns literal `\n`, `\t`, `\r`, `\"` and `\\` into their real characters.
fn unescape_literals(text: &str) -> Option<String> {
    // Only repair a block that was sent as one escaped line. A snippet with
    // real newlines is already structured and may legitimately contain a
    // literal `\n` inside a string.
    if text.contains('\n') || !text.contains('\\') {
        return None;
    }

    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        match chars.next() {
            Some('n') => out.push('\n'),
            Some('r') => out.push('\r'),
            Some('t') => out.push('\t'),
            Some('"') => out.push('"'),
            Some('\\') => out.push('\\'),
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }

    (out != text).then_some(out)
}

/// Explains where the requested text diverges from the current file.
fn diagnostic_hint(input: &Value, old: &str) -> Option<String> {
    let path = first_string(input, &["file_path", "filePath", "path", "file"])?.1;
    let content = std::fs::read_to_string(path).ok()?;
    let old_lines: Vec<&str> = old.lines().collect();
    let first = old_lines.iter().find(|line| !line.trim().is_empty())?;
    let content_lines: Vec<&str> = content.lines().collect();

    let positions: Vec<usize> = content_lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.trim() == first.trim())
        .map(|(index, _)| index + 1)
        .take(5)
        .collect();

    if !positions.is_empty() {
        if positions.len() > 1 {
            return Some(format!(
                "Diagnostic: the first non-empty old_string line matches lines {} in the file. \
                 Add surrounding lines so it identifies one location, or set replace_all=true.",
                positions
                    .iter()
                    .map(|line| line.to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }

        let start = positions[0] - 1;
        for (offset, old_line) in old_lines.iter().enumerate() {
            let expected = old_line.trim();
            if expected.is_empty() {
                continue;
            }
            match content_lines.get(start + offset) {
                Some(actual) if actual.trim() == expected => {}
                Some(actual) => {
                    return Some(format!(
                        "Diagnostic: the first line matches at line {}, but old_string line {} \
                         differs.\n  old_string: `{}`\n  file line {}: `{}`",
                        positions[0],
                        offset + 1,
                        clamp(old_line),
                        start + offset + 1,
                        clamp(actual)
                    ));
                }
                None => {
                    return Some(format!(
                        "Diagnostic: the match starts at line {} but old_string runs past the end \
                         of the file ({} lines).",
                        positions[0],
                        content_lines.len()
                    ));
                }
            }
        }

        return Some(format!(
            "Diagnostic: old_string matches the file starting at line {}.",
            positions[0]
        ));
    }

    let wanted = tokens(first);
    if wanted.is_empty() {
        return Some(
            "Diagnostic: no line in the file resembles the first old_string line. Re-read the file."
                .to_string(),
        );
    }

    let mut best: Option<(usize, f32, &str)> = None;
    for (index, line) in content_lines.iter().enumerate() {
        let score = token_overlap(&wanted, &tokens(line));
        if best.map(|(_, best, _)| score > best).unwrap_or(true) {
            best = Some((index + 1, score, line));
        }
    }

    match best {
        Some((line, score, text)) if score >= 0.34 => Some(format!(
            "Diagnostic: the closest line is line {} ({:.0}% similar): `{}`.",
            line,
            score * 100.0,
            clamp(text)
        )),
        _ => Some(
            "Diagnostic: no similar line was found. The snippet is probably from an older version \
             of the file; re-read it before editing."
                .to_string(),
        ),
    }
}

fn clamp(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= 160 {
        trimmed.to_string()
    } else {
        let short: String = trimmed.chars().take(160).collect();
        format!("{short}…")
    }
}

fn tokens(text: &str) -> HashSet<String> {
    text.split(|ch: char| !ch.is_alphanumeric() && ch != '_')
        .filter(|token| !token.is_empty())
        .map(|token| token.to_ascii_lowercase())
        .collect()
}

fn token_overlap(left: &HashSet<String>, right: &HashSet<String>) -> f32 {
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let intersection = left.intersection(right).count() as f32;
    let union = left.union(right).count() as f32;
    intersection / union
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_pasted_line_numbers() {
        let old = "   12\tfn main() {\n   13\t    let x = 1;\n   14\t}";
        let clean = strip_line_numbers(old).unwrap();
        assert_eq!(clean, "fn main() {\n    let x = 1;\n}");
    }

    #[test]
    fn keeps_code_that_starts_with_a_number() {
        // One line only: line numbers need a block to be recognised.
        assert_eq!(strip_line_numbers("1: value"), None);
    }

    #[test]
    fn strips_markdown_fence() {
        let text = "```rust\nlet x = 1;\nlet y = 2;\n```";
        assert_eq!(strip_code_fence(text).unwrap(), "let x = 1;\nlet y = 2;");
    }

    #[test]
    fn unescapes_literal_newlines() {
        assert_eq!(
            unescape_literals("let x = 1;\\nlet y = 2;").unwrap(),
            "let x = 1;\nlet y = 2;"
        );
    }

    #[test]
    fn diagnostic_reports_first_diverging_line() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("f.rs");
        std::fs::write(&path, "fn main() {\n    let x = 1;\n}\n").unwrap();
        let input = serde_json::json!({
            "file_path": path.to_str().unwrap(),
            "old_string": "fn main() {\n    let x = 2;",
            "new_string": "fn main() {\n    let x = 3;"
        });
        let hint = diagnostic_hint(&input, "fn main() {\n    let x = 2;").unwrap();
        assert!(hint.contains("old_string line 2 differs"));
        assert!(hint.contains("let x = 1;"));
    }

    #[tokio::test]
    async fn edit_accepts_old_string_copied_with_line_numbers() {
        use std::sync::Arc;

        use cersei::tools::permissions::AllowAll;
        use cersei::tools::{CostTracker, Extensions};

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("f.rs");
        std::fs::write(&path, "fn main() {\n    let x = 1;\n}\n").unwrap();

        let ctx = ToolContext {
            working_dir: dir.path().to_path_buf(),
            session_id: "edit-test".into(),
            permissions: Arc::new(AllowAll),
            cost_tracker: Arc::new(CostTracker::new()),
            mcp_manager: None,
            extensions: Extensions::default(),
        };

        let result = TolerantEditTool::new()
            .execute(
                serde_json::json!({
                    "file_path": path.to_str().unwrap(),
                    "old_string": "   1\tfn main() {\n   2\t    let x = 1;\n   3\t}",
                    "new_string": "fn main() {\n    let x = 2;\n}"
                }),
                &ctx,
            )
            .await;

        assert!(!result.is_error, "unexpected error: {}", result.content);
        assert!(
            std::fs::read_to_string(&path).unwrap().contains("let x = 2;"),
            "the edit was not applied"
        );
    }
}
