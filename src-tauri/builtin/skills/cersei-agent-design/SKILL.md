---
name: cersei-agent-design
description: Design rules for cersei agents — role prompts, tool sets, permission policy, limits, and model choice. Load when creating or reviewing an agent profile.
---

# Designing a cersei agent

## Start from the job

Write one sentence: "This agent <does what> for <whom>, and stops when <condition>."
If the sentence needs "and also", split the role or make the extra work a skill.

## Prompt shape

A good profile prompt covers what is specific to the role. The app always prepends
its shared operating contract (loop, tool map, stop conditions, environment), so the
profile should add, in order:

1. **Identity and scope** — who the agent is, what it owns, what it must not do.
2. **Workflow** — the ordered steps for a typical request in this role
   (inspect → plan → act → verify → report).
3. **Decision rules** — when to ask, when to proceed, when to stop.
4. **Output contract** — the format this role must produce.
5. **Hard boundaries** — approvals, secrets, network, destructive commands.

Do not restate the shared contract (OS, shell, tool list, "read before editing"):
duplicating it wastes tokens and can contradict the runtime. Keep the profile under
~1,000 words.

## Tool sets

| Role | Minimum tools |
| --- | --- |
| Researcher | `read`, `glob`, `grep`, `webFetch`, `todoWrite` |
| Architect (this app) | file tools + `skill` + `webFetch` + `askUser` + `todoWrite` + `proposeProfile` |
| Coder | all file tools + `bash`/`powershell` + `codeSearch` + `todoWrite` + `skill` |
| Reviewer | `read`, `grep`, `glob`, `todoWrite` (no write/execute) |

Add `task*`/`sendMessage` only when the role genuinely delegates. Add `lsp` when the
workspace is a codebase and the tool is configured.

## Permission policy

- `read-only` — analysis, review, research. Preferred whenever writes are unnecessary.
- `ask` — default for anything that writes, executes, or uses the network.
- `allow-all` — only for a sandbox or a role the user explicitly trusts; state the risk.
- `deny-all` — a hard stop, useful for a plan-only agent.

Never describe `allow-all` as "convenient". It removes the user's review step.

## Limits

- `maxTurns`: 20–40 for focused work, 60–80 for coding, 100+ only for batch jobs.
- `maxTokens`: 8k–16k output for most agents; 32k only when long files are expected.
- `temperature`: 0.1–0.3 for code/config, 0.4–0.7 for ideation.
- `thinkingBudget`: leave 0 unless the provider supports it and the task needs it.
- `autoCompact`: true, threshold 0.75–0.85.

## Model choice

Pick a model that the configured provider actually serves. A profile does not store a
model id in this app; the pane's provider/model selection supplies it. Mention model
requirements (tool calling, long context) in the profile description instead.

## Review checklist

- [ ] One clear responsibility.
- [ ] Prompt is self-contained and names its tools.
- [ ] Tool set is minimal; no shell/write without a reason.
- [ ] Policy `ask` or stricter for risky tools.
- [ ] Limits bounded; auto-compact on.
- [ ] No secrets, no fabricated verification.
- [ ] Output language and format are explicit.
