---
name: cersei-runtime-app
description: This app's agent profile schema, Rust commands, file locations, and boundaries. Load before proposing a profile or editing app-owned files.
---

# This app's agent system

## Files

- `<app-data>/agents/<id>.json` — user agent profiles (single source of truth).
- `<app-data>/cersei/skills/<name>/SKILL.md` — bundled read-only skills.
- `<app-data>/sessions/<pane>.jsonl` — transcripts owned by Rust.
- `localStorage` — UI-only state: providers, MCP servers, skill toggles, layout,
  drafts. Profiles are **not** stored there in the desktop app.

`<app-data>` is Tauri's `app_data_dir()` (on Windows usually
`%APPDATA%\app.qirtas.desktop`, following the app identifier).

## Profile schema (schemaVersion 1)

```json
{
  "schemaVersion": 1,
  "id": "reviewer",
  "name": "Reviewer",
  "description": "Reviews changes without editing files.",
  "short": "RV",
  "builtin": false,
  "managed": false,
  "systemPrompt": "…",
  "tools": ["read", "grep", "glob", "todoWrite"],
  "permissionPolicy": "read-only",
  "maxTurns": 30,
  "maxTokens": 12000,
  "temperature": 0.2,
  "thinkingBudget": 0,
  "autoCompact": true,
  "compactThreshold": 0.8,
  "mcpServers": [],
  "skills": [],
  "skillsMode": "selected",
  "mcpMode": "selected",
  "createdAt": 1730000000000,
  "updatedAt": 1730000000000
}
```

- `id`: lowercase `[a-z0-9_-]`, 1–64 chars. `general` (default) and `architect` are
  reserved built-ins.
- `builtin`, `managed`, and timestamps are set by the store; incoming values are
  ignored.
- Tools must be in the app's known list; unknown ids reject the whole profile.
  `"*"` means “every tool with a working backend” and is reserved for the app-managed
  `general` agent. A stored user profile always gets a concrete list.
- `skillsMode` / `mcpMode` are `"all"` or `"selected"`. `"all"` follows the user's
  enabled skills/servers and still honours the global disable list; `"selected"` uses
  exactly `skills` / `mcpServers`, so an empty list means **none**. Files written
  before these fields existed load as `"all"`, and new agents start as `"selected"`.
- At least one tool is required. Limits are clamped by the store.

## Rust commands

- `agents_list` → `AgentProfile[]` (built-ins first; `general` has `managed: true`).
- `agents_save(profile)` → saved profile; rejects built-in ids and invalid data.
- `agents_delete(id)` → removes a user profile; rejects built-ins.
- `skills_list(workspace, roots)` → includes the bundled root with source `builtin`.
- `agent_start` receives the resolved profile config (tools, policy, limits, prompt,
  `skillsMode` / `mcpMode`) and adds `ProposeAgentProfile` when `proposeProfile` is in
  the tool list.

## Profile proposals

`ProposeAgentProfile` validates the profile and emits `profileProposal` to the UI. It
does **not** write a file. The user sees the name, description, tools, policy, limits,
and warnings (shell, write, `allow-all`, high turns), then approves or rejects.
Approval calls `agents_save`; rejection leaves the store untouched.

## Boundaries

- Do not edit `<app-data>/agents` directly; propose instead.
- Do not add secrets to profiles, skills, or MCP JSON.
- Do not enable `allow-all` or shell tools without an explicit risk note.
- File writes belong inside the workspace; anything outside needs a user request.
- A profile change applies to new sessions; rebuilding an existing session carries the
  messages over.
