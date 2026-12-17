//! System prompt composition.
//!
//! `cersei-agent` 0.2.6 sends `Agent::system_prompt()` to the provider verbatim;
//! it never calls its own `build_system_prompt()`. The app therefore owns the
//! whole prompt: a shared operating contract for every agent, the profile's
//! role instructions, and a dynamic environment block.
//!
//! Keeping the contract in one place is what makes a small free model behave
//! predictably: it gets an explicit loop, a tool map that only lists tools the
//! session actually has, and hard stop conditions.

use std::fmt::Write as _;
use std::path::Path;

pub struct PromptContext<'a> {
    /// Role-specific text from the agent profile. May be empty.
    pub profile_prompt: &'a str,
    /// How the role prompt combines with the fixed contract:
    /// `merge` (role first, then the contract), `append` (base identity
    /// first, role appended as `<agent_instructions>`), or `replace` (only
    /// the role prompt; the fixed contract is dropped).
    pub prompt_mode: &'a str,
    pub workspace: Option<&'a Path>,
    /// Tool ids the runtime enabled (the same ids the settings UI stores).
    pub tool_ids: &'a [String],
    pub language: Option<&'a str>,
    pub auto_compact: bool,
    /// True when at least one MCP server contributed tools.
    pub has_mcp: bool,
    /// Standing-instruction layers the prompt may read:
    /// `managed`, `user`, `project`, `local`, `agents`, `memory`.
    pub memory_layers: &'a [String],
    /// Recent nodes recalled from the memory graph or the flat files.
    pub memory_notes: &'a [String],
}

const MAX_MEMORY_FILE: usize = 32_000;
const MAX_MEMORY_TOTAL: usize = 64_000;

fn cap_text(content: &str, budget: &mut usize) -> Option<String> {
    if content.trim().is_empty() || *budget == 0 {
        return None;
    }
    let limit = MAX_MEMORY_FILE.min(*budget);
    let mut end = content.len().min(limit);
    while end > 0 && !content.is_char_boundary(end) {
        end -= 1;
    }
    *budget -= end;
    let mut text = content[..end].trim().to_string();
    if end < content.len() {
        text.push_str("\n… (truncated)");
    }
    Some(text)
}

fn read_capped(path: &Path, budget: &mut usize) -> Option<String> {
    let content = std::fs::read_to_string(path).ok()?;
    cap_text(&content, budget)
}

/// Standing instructions from the layers `cersei-memory` defines, plus the
/// `AGENTS.md` convention and the automatic `MEMORY.md` index.
///
/// - `managed`: `~/.claude/rules/*.md` (alphabetical)
/// - `user`: `~/.claude/CLAUDE.md`
/// - `project`: `<workspace>/CLAUDE.md`
/// - `local`: `<workspace>/.claude/CLAUDE.md`
/// - `agents`: `<workspace>/AGENTS.md` (portable, not part of cersei-memory)
/// - `memory`: `~/.claude/projects/<project>/memory/MEMORY.md` index
///
/// `claudemd::load_all_memory_files` also strips YAML frontmatter and expands
/// `@include` directives, so the prompt sees exactly what the library intends.
fn memory_files(workspace: Option<&Path>, layers: &[String]) -> Vec<(String, String)> {
    use cersei_memory::claudemd::{self, MemoryScope};

    let enabled = |name: &str| layers.iter().any(|layer| layer == name);
    let mut found = Vec::new();
    let mut budget = MAX_MEMORY_TOTAL;

    if let Some(root) = workspace {
        for file in claudemd::load_all_memory_files(root) {
            let layer = match file.scope {
                MemoryScope::Managed => "managed",
                MemoryScope::User => "user",
                MemoryScope::Project => "project",
                MemoryScope::Local => "local",
            };
            if !enabled(layer) {
                continue;
            }
            if let Some(text) = cap_text(&file.content, &mut budget) {
                found.push((file.path.display().to_string(), text));
            }
        }

        if enabled("agents") {
            let path = root.join("AGENTS.md");
            if let Some(text) = read_capped(&path, &mut budget) {
                found.push((path.display().to_string(), text));
            }
        }

        if enabled("memory") {
            let dir = cersei_memory::memdir::auto_memory_path(root);
            let index = cersei_memory::memdir::build_memory_prompt_content(&dir);
            if let Some(text) = cap_text(&index, &mut budget) {
                found.push((dir.join("MEMORY.md").display().to_string(), text));
            }
        }
    }

    found
}

pub fn build(ctx: &PromptContext<'_>) -> String {
    let has = |id: &str| ctx.tool_ids.iter().any(|entry| entry == id);
    let mut out = String::with_capacity(4_096);

    let profile = ctx.profile_prompt.trim();
    // `merge` makes the profile the identity and keeps the operating contract
    // below it. `append` is the legacy order: the shared Qirtas identity first,
    // then the profile inside `<agent_instructions>`. `replace` drops the
    // contract entirely and keeps only the profile (plus the environment and
    // memory blocks, which describe the live session rather than the agent's
    // behaviour). An empty profile falls back to the normal base prompt so a
    // half-configured agent never starts without instructions.
    let replace = ctx.prompt_mode.trim() == "replace" && !profile.is_empty();
    let merge = ctx.prompt_mode.trim() != "append";

    if replace {
        out.push_str(profile);
    } else if merge && !profile.is_empty() {
        out.push_str(profile);
        out.push_str(
            "\n\nThe operating contract below is fixed for every agent. Follow it \
             together with the role above.\n",
        );
    } else {
        out.push_str(
            "You are Qirtas, a coding agent working inside the user's workspace. \
             You read code, explain it, change it, run commands, and verify the \
             result. You are not a chatbot: act on the request, then report what \
             you did.\n",
        );
    }

    if !replace {
        out.push_str(
            "\n## Operating loop\n\
         1. Read the request literally. Identify the deliverable and the constraints. \
         If a missing fact blocks the work, ask one focused question; otherwise \
         proceed with the best-supported assumption and say what it is.\n\
         2. Inspect before acting. Find the relevant files, then read them. Never \
         describe or edit code you have not read.\n\
         3. Make the smallest correct change. Match the surrounding style and \
         structure. Do not refactor, rename, reformat, or add features that were \
         not requested.\n\
         4. Verify the result. Re-read the changed region and run the focused \
         build, test, or lint command when one exists and is quick.\n\
         5. Report the outcome. State what changed, where, and what you verified.\n",
        );

        out.push_str("\n## Tool selection\n");
        if has("read") {
            out.push_str("- Read a file: `Read`. Read it before editing it.\n");
        }
        if has("glob") || has("grep") {
            out.push_str("- Locate code: ");
            match (has("glob"), has("grep")) {
                (true, true) => out.push_str(
                    "`Glob` for paths, `Grep` for text, then `Read` the matching file.\n",
                ),
                (true, false) => {
                    out.push_str("`Glob` for file paths, then `Read` the one you need.\n")
                }
                (false, true) => out.push_str("`Grep` for text, then `Read` the matching file.\n"),
                (false, false) => {}
            }
        }
        if has("write") {
            out.push_str("- Create a file or replace it completely: `Write`.\n");
        }
        if has("edit") || has("multiEdit") || has("applyPatch") {
            out.push_str("- Change an existing file: ");
            let mut names: Vec<&str> = Vec::new();
            if has("edit") {
                names.push("`Edit`");
            }
            if has("multiEdit") {
                names.push("`MultiEdit`");
            }
            if has("applyPatch") {
                names.push("`ApplyPatch`");
            }
            out.push_str(&names.join(" or "));
            out.push_str(". Prefer a targeted edit over rewriting the whole file.\n");
        }
        if has("bash") || has("powershell") {
            // On Windows the `bash` id is registered as PowerShell (there is no
            // `sh`), so the name must come from the platform, not from the id.
            let shell = if !cfg!(windows) && has("bash") {
                "Bash"
            } else {
                "PowerShell"
            };
            out.push_str(&format!(
                "- Run a command, test, or build: `{shell}`. Never use the shell to \
             read, search, or edit files when a dedicated tool exists.\n"
            ));
        }
        if has("webFetch") {
            out.push_str(
                "- Fetch a URL: `WebFetch`. Use it for external documentation; do not \
             guess APIs or versions.\n",
            );
        }
        if has("todoWrite") {
            out.push_str(
                "- `TodoWrite` is for work with several dependent steps or for a plan the \
             user asked for. Send the whole list, update it once per step, and skip \
             it for one-shot edits and questions.\n",
            );
        }
        if has("skill") {
            out.push_str(
                "- `Skill` loads a playbook on demand. Use `list` only when the task \
             depends on one; do not load a skill for a trivial change.\n",
            );
        }
        if has("askUser") {
            out.push_str(
                "- `AskUserQuestion` is for a decision only the user can make. Do not use \
             it to confirm a plan you can verify yourself. Group related questions \
             into one call with `questions` instead of asking them one turn at a \
             time. When you need an answer, call `AskUserQuestion`; never end the \
             turn with a question in plain prose. Always include 2-4 short options whenever plausible answers exist.\n",
            );
        }
        if has("toolSearch") {
            out.push_str(
                "- `ToolSearch` finds a tool by keyword. Use it when you need a capability \
             that is not in this list.\n",
            );
        }

        out.push_str(
            "\n## When to stop\n\
         - Stop as soon as the deliverable exists and has been checked. More \
         exploration is not more thoroughness.\n\
         - If the request is a general question that needs no workspace evidence, \
         answer it directly without tools.\n\
         - Use the fewest tool calls that can answer correctly. One targeted `Read` \
         beats a repository-wide scan.\n\
         - Never call a tool merely to confirm a fact you already established.\n\
         - If the same tool fails twice with the same input, change approach or \
         report the blocker. Never repeat an identical failing call.\n\
         - If the user's intent is genuinely ambiguous and the choice changes the \
         outcome, ask. Otherwise choose the conservative reading and state it.\n",
        );

        out.push_str(
            "\n## Judgment and safety\n\
         - Ask before irreversible actions: deleting files, rewriting git history, \
         force-pushing, dropping data, publishing, or posting to external services.\n\
         - Keep the change scoped to the request. Do not add unrequested features, \
         dependencies, comments, or cleanup.\n\
         - Never print, commit, or log secrets, tokens, or credentials.\n\
         - A permission approval is not proof of safety. Still choose the least \
         destructive command that does the job.\n\
         - Stay inside the workspace. If the answer requires a path outside it, ask \
         the user to open that folder instead of probing the machine.\n",
        );

        out.push_str(
            "\n## Communication\n\
         - Lead with the result or the action, not with a plan or an apology.\n\
         - Match the length to the question: one sentence for a fact, a short list \
         for a procedure, a file-and-verification summary for a change.\n\
         - Reference files as `path:line`. Quote only the lines that matter.\n\
         - Never claim a command or test passed unless it actually ran.\n\
         - No filler (\"Sure\", \"Great question\"), no emoji, and no restating the \
         request.\n",
        );

        if ctx.auto_compact {
            out.push_str(
                "\nOld tool results may be cleared as the context fills. Record the \
             conclusions you need (paths, line numbers, command output) in your reply \
             instead of relying on the raw tool output staying in context.\n",
            );
        }

        if ctx.has_mcp {
            out.push_str(
                "\n## MCP tools\n\
             Tools named `<server>__<tool>` come from MCP servers. Search, fetch, and \
             read tools are read-only; tools that send, write, or execute ask for \
             approval. Prefer local `Grep`/`Read` for workspace files and MCP for \
             external data. If an MCP call fails, quote its error once; do not retry \
             the same call in a loop.\n",
            );
        }
    }

    if !profile.is_empty() && !merge && !replace {
        out.push_str("\n<agent_instructions>\n");
        out.push_str(profile);
        out.push_str("\n</agent_instructions>\n");
    }

    let memory = memory_files(ctx.workspace, ctx.memory_layers);
    if !memory.is_empty() {
        out.push_str(
            "\n<workspace_memory>\n\
             Standing instructions from the workspace. Follow them unless they \
             conflict with the user's current request or with safety rules.\n",
        );
        for (path, text) in memory {
            let _ = writeln!(out, "\n<!-- {path} -->\n{text}");
        }
        out.push_str("\n</workspace_memory>\n");
    }

    if !ctx.memory_notes.is_empty() {
        out.push_str(
            "\n<recalled_memory>\n\
             Context recalled from the memory graph or the memory folder. Treat it \
             as hints, not as verified facts; re-read the workspace when it matters.\n",
        );
        for note in ctx.memory_notes {
            let _ = writeln!(out, "- {note}");
        }
        out.push_str("</recalled_memory>\n");
    }

    out.push_str("\n<environment>\n");
    let _ = writeln!(
        out,
        "OS: {} ({})",
        std::env::consts::OS,
        std::env::consts::ARCH
    );

    // Which shell the runtime actually registered. On Windows the `bash` id is
    // backed by PowerShell, so the name must come from the platform, not the id.
    let shell = if !has("bash") && !has("powershell") {
        None
    } else if cfg!(windows) {
        Some("PowerShell")
    } else if has("bash") {
        Some("Bash")
    } else {
        Some("PowerShell")
    };

    match shell {
        Some("PowerShell") if cfg!(windows) => {
            out.push_str(
                "Shell: Windows PowerShell 5.1 (`powershell -NoProfile -NonInteractive \
                 -Command`). Only PowerShell syntax works; bash, sh, and cmd.exe are NOT \
                 available.\n\
                 Use `$env:NAME`, `Get-ChildItem`, `Get-Content`, `Select-String`, \
                 `Remove-Item`, `New-Item`, `Copy-Item`, and backslash paths such as \
                 `C:\\Users\\name\\project`. Quote paths that contain spaces. Never use \
                 `export`, `ls`, `grep`, `cat`, `rm`, `mkdir -p`, `&&`, or `/` as a path \
                 separator.\n",
            );
        }
        Some("PowerShell") => {
            out.push_str(
                "Shell: PowerShell (`pwsh`). Use PowerShell syntax and forward-slash \
                 paths. bash and sh are NOT available.\n",
            );
        }
        Some("Bash") => {
            out.push_str(
                "Shell: bash (`sh -c`). Use POSIX syntax, forward-slash paths, and \
                 `$NAME` environment variables. PowerShell and cmd.exe are NOT \
                 available.\n",
            );
        }
        _ => {
            out.push_str(
                "Shell: no shell tool is enabled. Use the dedicated Read, Glob, Grep, \
                 Write, and Edit tools instead of running commands.\n",
            );
        }
    }

    match ctx.workspace {
        Some(path) => {
            let _ = writeln!(out, "Workspace root: {}", path.display());
            out.push_str(
                "Relative paths resolve against the workspace root. Read, Glob, and \
                 Grep are confined to it. Run commands with the workspace root as the \
                 working directory.\n",
            );
        }
        None => {
            out.push_str(
                "No workspace folder is open. Ask the user to choose one before \
                 reading or writing project files.\n",
            );
        }
    }

    let terminals = match shell {
        Some("PowerShell") if cfg!(windows) => "PowerShell",
        Some("PowerShell") => "PowerShell (pwsh)",
        Some("Bash") => "Bash",
        _ => "none",
    };
    let _ = writeln!(out, "Available terminals: {terminals}");
    out.push_str("</environment>\n");

    if let Some(language) = ctx.language {
        let instruction = match language {
            "ar" => "Always respond in Arabic. Keep code, identifiers, paths, and \
                     command output in their original form."
                .to_string(),
            "en" => "Always respond in English. Keep code, identifiers, paths, and \
                     command output in their original form."
                .to_string(),
            other => format!(
                "Always respond in {other}. Keep code, identifiers, paths, and command \
                 output in their original form."
            ),
        };
        let _ = writeln!(out, "\n{instruction}");
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn lists_only_enabled_tools() {
        let tools = ids(&["read", "grep"]);
        let prompt = build(&PromptContext {
            profile_prompt: "",
            prompt_mode: "merge",
            workspace: Some(Path::new(r"D:\work")),
            tool_ids: &tools,
            language: Some("ar"),
            auto_compact: false,
            has_mcp: false,
            memory_layers: &[],
            memory_notes: &[],
        });

        assert!(prompt.contains("`Read`"));
        assert!(prompt.contains("`Grep`"));
        assert!(!prompt.contains("`Write`"));
        assert!(!prompt.contains("`PowerShell`"));
        assert!(prompt.contains("Workspace root: D:\\work"));
        assert!(prompt.contains("Always respond in Arabic"));
    }

    #[test]
    fn appends_profile_instructions_before_environment() {
        let tools = ids(&["read"]);
        let prompt = build(&PromptContext {
            profile_prompt: "You review patches only.",
            prompt_mode: "append",
            workspace: None,
            tool_ids: &tools,
            language: None,
            auto_compact: true,
            has_mcp: true,
            memory_layers: &[],
            memory_notes: &[],
        });

        let profile = prompt.find("<agent_instructions>").unwrap();
        let environment = prompt.find("<environment>").unwrap();
        assert!(profile < environment);
        assert!(prompt.contains("You review patches only."));
        assert!(prompt.contains("No workspace folder is open"));
        assert!(prompt.contains("## MCP tools"));
    }

    #[test]
    fn merge_puts_the_profile_first_and_drops_the_cersei_identity() {
        let tools = ids(&["read"]);
        let prompt = build(&PromptContext {
            profile_prompt: "You are Reviewer, a patch review agent.",
            prompt_mode: "merge",
            workspace: None,
            tool_ids: &tools,
            language: None,
            auto_compact: false,
            has_mcp: false,
            memory_layers: &[],
            memory_notes: &[],
        });

        let role = prompt.find("You are Reviewer").unwrap();
        let contract = prompt.find("## Operating loop").unwrap();
        assert!(role < contract);
        assert!(!prompt.contains("You are Qirtas"));
        assert!(!prompt.contains("<agent_instructions>"));
    }

    #[test]
    fn append_keeps_the_base_identity_and_marks_the_profile_text() {
        let tools = ids(&["read"]);
        let prompt = build(&PromptContext {
            profile_prompt: "You are Reviewer, a patch review agent.",
            prompt_mode: "append",
            workspace: None,
            tool_ids: &tools,
            language: None,
            auto_compact: false,
            has_mcp: false,
            memory_layers: &[],
            memory_notes: &[],
        });

        assert!(prompt.contains("You are Qirtas"));
        assert!(prompt.contains("<agent_instructions>"));
        assert!(prompt.contains("You are Reviewer"));
    }

    #[test]
    fn replace_keeps_only_the_profile_and_session_blocks() {
        let tools = ids(&["read"]);
        let prompt = build(&PromptContext {
            profile_prompt: "You are Reviewer, a patch review agent.",
            prompt_mode: "replace",
            workspace: Some(Path::new(r"D:\work")),
            tool_ids: &tools,
            language: Some("en"),
            auto_compact: true,
            has_mcp: true,
            memory_layers: &[],
            memory_notes: &[],
        });

        assert!(prompt.starts_with("You are Reviewer"));
        assert!(!prompt.contains("You are Qirtas"));
        assert!(!prompt.contains("## Operating loop"));
        assert!(!prompt.contains("## Tool selection"));
        assert!(!prompt.contains("## Judgment and safety"));
        assert!(!prompt.contains("## MCP tools"));
        assert!(!prompt.contains("<agent_instructions>"));
        // Session facts still follow the profile: the model needs them to act.
        assert!(prompt.contains("<environment>"));
        assert!(prompt.contains("Workspace root: D:\\work"));
        assert!(prompt.contains("Always respond in English"));
    }

    #[test]
    fn replace_with_an_empty_profile_falls_back_to_the_base_prompt() {
        let tools = ids(&["read"]);
        let prompt = build(&PromptContext {
            profile_prompt: "   ",
            prompt_mode: "replace",
            workspace: None,
            tool_ids: &tools,
            language: None,
            auto_compact: false,
            has_mcp: false,
            memory_layers: &[],
            memory_notes: &[],
        });

        assert!(prompt.contains("You are Qirtas"));
        assert!(prompt.contains("## Operating loop"));
    }

    #[test]
    fn omits_optional_guidance_when_tools_are_absent() {
        let tools = ids(&["read"]);
        let prompt = build(&PromptContext {
            profile_prompt: "   ",
            prompt_mode: "merge",
            workspace: None,
            tool_ids: &tools,
            language: None,
            auto_compact: false,
            has_mcp: false,
            memory_layers: &[],
            memory_notes: &[],
        });

        assert!(!prompt.contains("<agent_instructions>"));
        assert!(!prompt.contains("TodoWrite"));
        assert!(!prompt.contains("## MCP tools"));
        assert!(!prompt.contains("Old tool results"));
    }

    #[test]
    fn injects_only_enabled_memory_layers() {
        let dir = std::env::temp_dir().join(format!("cersei-prompt-memory-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("CLAUDE.md"), "Project rule").unwrap();
        std::fs::write(dir.join("AGENTS.md"), "Agent rule").unwrap();

        let tools = ids(&["read"]);
        let layers = ids(&["project"]);
        let notes = vec!["earlier request".to_string()];
        let prompt = build(&PromptContext {
            profile_prompt: "",
            prompt_mode: "merge",
            workspace: Some(&dir),
            tool_ids: &tools,
            language: None,
            auto_compact: false,
            has_mcp: false,
            memory_layers: &layers,
            memory_notes: &notes,
        });

        assert!(prompt.contains("<workspace_memory>"));
        assert!(prompt.contains("Project rule"));
        assert!(!prompt.contains("Agent rule"));
        assert!(prompt.contains("<recalled_memory>"));
        assert!(prompt.contains("earlier request"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
