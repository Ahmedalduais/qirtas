---
name: cersei-tools-prompts
description: Catalogue of cersei 0.2.6 built-in tools and the prompt rules that make tool use reliable. Load when choosing tools or writing tool-facing instructions.
---

# Built-in tools and prompt rules

## Tool catalogue

| Group | Ids |
| --- | --- |
| Files | `read`, `write`, `edit`, `multiEdit`, `applyPatch`, `glob`, `grep`, `codeSearch`, `notebookEdit` |
| Shell | `bash`, `powershell` |
| Web | `webFetch` |
| Planning | `enterPlanMode`, `exitPlanMode`, `todoWrite` |
| Schedule | `cronCreate`, `cronList`, `cronDelete`, `sleep`, `remoteTrigger` |
| Orchestration | `sendMessage`, `taskCreate`, `taskGet`, `taskUpdate`, `taskList`, `taskStop`, `taskOutput` |
| Worktree | `enterWorktree`, `exitWorktree` |
| Meta | `skill`, `lsp`, `toolSearch`, `askUser`, `syntheticOutput`, `config` |

`cersei::tools::all()` returns 34; `skill`, `lsp`, and `toolSearch` are constructed
manually. VM tools are behind the `vms` feature and are not used here.

Some catalogue entries have no working backend in this app yet: `enterWorktree`,
`exitWorktree`, the `cron*` / `task*` / `sendMessage` set, `remoteTrigger`, `config`,
and `proposeProfile`. They stay in the catalogue and the picker so a specialised
agent can request them once the infrastructure exists, but the general agent's `"*"`
wildcard resolves to the working set only.

## Notes per tool

- `read` returns numbered lines; `write` overwrites; `edit` replaces an exact string;
  `multiEdit` applies several replacements atomically; `applyPatch` takes a unified
  diff. Prefer `edit` over rewriting a whole file.
- `glob` matches paths; `grep` searches contents; `codeSearch` does symbol-aware search.
- `bash`/`powershell` are the highest-risk tools. They need approval under `ask`.
  On Windows both ids register `PowerShellTool`, so write `PowerShell` in the prompt;
  elsewhere `bash` is the real shell.
- `todoWrite` sends the **entire** list each call; the UI replaces the task panel.
- `askUser` asks a structured question; use it sparingly.
- `skill` lists/loads a skill; the body is only read on demand.
- `toolSearch` indexes only the tools that were actually enabled.
- `lsp` needs a workspace path and a running language server.

## Prompt rules that matter

1. **Name the tools the agent may use.** Models pick tools more reliably when the
   prompt says "use Glob/Grep to inspect, Edit to change" rather than "use your tools".
2. **Describe approval etiquette.** Under `ask`, the user sees the command; explain why
   it is needed instead of retrying a denied call.
3. **One verification step per change.** After an edit, run the relevant test/build or
   read the file back. Never claim a command passed if it was not run.
4. **Stop conditions.** Say what "done" means and when to ask instead of guessing.
5. **No hidden instructions.** `system_prompt()` is sent verbatim. The app prepends a
   shared operating contract, so a profile prompt should state role-specific rules and
   must not assume any other hidden instruction exists.
6. **Don't dump documentation.** Summarize the rule; load a skill for the long version.

## Permission levels

`None` < `ReadOnly` < `Write` < `Execute` < `Dangerous` < `Forbidden`. A policy can
auto-approve up to a level or ask per call. Shell tools are `Execute`. MCP tools are
mapped from the server's `readOnlyHint`/`destructiveHint` when present, otherwise from
their name: search/fetch/read/list tools are `ReadOnly`; send/write/execute tools are
`Execute`; unknown tools fail closed as `Execute`.
