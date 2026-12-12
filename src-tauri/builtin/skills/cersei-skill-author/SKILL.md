---
name: cersei-skill-author
description: SKILL.md format, discovery paths, and authoring rules for cersei/Claude-style skills. Load when creating or fixing a skill.
---

# Authoring a skill

## Where skills live

Discovery order (first match wins for a duplicate name):

1. `<workspace>/.claude/skills/<name>/SKILL.md`
2. `<workspace>/skills/<name>/SKILL.md`
3. `~/.claude/skills/<name>/SKILL.md`
4. Extra roots configured in Settings → MCP & Skills.
5. The app's bundled read-only root (`<app-data>/cersei/skills`).

A skill can also be a single Markdown file (`skills/<name>.md`) or a command in
`.claude/commands/*.md`. One nested level is scanned.

## Format

```markdown
---
name: pdf-extract
description: Extract text and tables from a PDF. Use when the user supplies a PDF path.
---

# PDF extract

Steps, commands, examples, and common failures.
```

- `name` defaults to the folder/file name if omitted.
- `description` is what the model sees in the skill list. Make it a trigger sentence:
  what it does **and when to use it**. Keep it under ~180 characters.
- The body is loaded only when the skill is invoked, so it can be detailed. Keep the
  front matter tiny.

## Invocation

The `Skill` tool lists available skills and loads one by name. `.claude/commands` files
support `$ARGUMENTS`; substitute the user's text into the command. Skills may reference
scripts in their folder; use paths relative to `SKILL.md`.

## Writing rules

- One skill = one procedure. Split unrelated steps.
- Put the command first, then explain. Agents copy commands.
- State prerequisites (binary, OS, env var) and failure modes.
- Never include secrets. Read them from the environment or the app's keyring.
- Test the command on a small input before shipping the skill.
- Prefer deterministic scripts over prose when the task is mechanical.

## Progressive disclosure

Don't paste the skill body into the system prompt. The prompt should mention that the
skill exists; the model loads it on demand. This keeps the context small and makes
skills composable.

## This app

- User-created skills should go under `<workspace>/.claude/skills/`.
- The settings UI lists skills and can disable them by name; disabled skills are hidden
  from the list and refused if called directly.
- Bundled skills are marked `builtin` and refreshed by the app.
