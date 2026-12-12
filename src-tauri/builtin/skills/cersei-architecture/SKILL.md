---
name: cersei-architecture
description: How cersei 0.2.6 runs an agent — AgentBuilder, turn loop, events, sessions, permissions, and compaction. Load when explaining or debugging runtime behavior.
---

# cersei architecture (0.2.6)

## Crates

- `cersei` — umbrella crate; `cersei::prelude` re-exports `Agent`, `AgentBuilder`,
  `AgentEvent`, providers, tools, and `async_trait`.
- `cersei-agent` — the turn loop, conversation state, compaction, hooks, and the
  `Agent::builder()` API.
- `cersei-tools` — `Tool` trait, permission policy trait, built-in tools.
- `cersei-provider` (Google/OpenAI adapters) — streaming model calls.
- `cersei-mcp` — stdio MCP client. 0.2.6 does **not** implement SSE transport.

## Building an agent

```rust
let agent = Agent::builder()
    .provider_boxed(provider)      // Box<dyn Provider>
    .model("gemini-3.6-flash")     // also used by the loop; do not omit
    .tools(tools)                  // Vec<Box<dyn Tool>>
    .permission_policy(ArcPolicy(policy))
    .max_turns(40)
    .max_tokens(12_000)
    .temperature(0.2)
    .auto_compact(true)
    .compact_threshold(0.8)
    .working_dir(path)
    .session_id("agent-pane-1")
    .system_prompt(prompt)         // replaces all default prompt parts
    .with_messages(history)        // resume a transcript
    .build()?;
```

`system_prompt()` is a full replacement, not an addition. If the app needs tool
instructions, approval etiquette, or output rules, they must be in that string.

## Turn loop

1. Build `ModelRequest` from system prompt + messages + tool schemas.
2. Stream text/thinking deltas and tool calls from the provider.
3. Execute tools sequentially; append results as messages.
4. Stop on `end_turn`, `max_tokens`, `tool_use`/`stop_sequence`, or `max_turns`.
5. Emit `AgentEvent`s and persist the conversation when configured.

`AgentEvent` includes `TextDelta`, `ThinkingDelta`, `ToolStart`, `ToolEnd`,
`TurnStart`, `TurnComplete`, `ModelRequest/Response`, `TokenWarning`,
`CompactStart/End`, `CostUpdate`, `SubAgentSpawned/Complete`, `HookFired/Blocked`,
`SessionLoaded/Saved`, `Status`, `Error`, `Complete`, and `Injected`.

## Control channel caveat

`AgentStream` has a control channel for approvals/injection/cancel, but the 0.2.6 loop
does not poll it (`_control_rx`). The app therefore:

- cancels with `Agent::cancel()` on the stored handle;
- queues injected messages and runs them as the next turn after `Complete`;
- implements `PermissionPolicy` asynchronously: emit `permissionRequired`, wait on a
  `oneshot`, then return the decision.

## Sessions

- `Agent::messages()` returns the live transcript.
- Persist it yourself (JSONL) or enable cersei's SQLite session store.
- To resume: `.with_messages(history)` on a new builder; to change tools/limits while
  keeping the conversation, rebuild with the same history.
- Session ids must be stable per UI pane; the app uses `agent-<pane>`.

## Compaction

- `auto_compact(true)` plus `compact_threshold` (0.4–0.98) triggers by token usage.
- Overflow compaction can still fire below the threshold.
- Compaction replaces older messages with a summary; the UI should expect
  `CompactStart`/`CompactEnd` and a changed message count.

## Permissions

- `PermissionLevel`: `None`, `ReadOnly`, `Write`, `Execute`, `Dangerous`, `Forbidden`.
- Policies: `AllowAll`, `AllowReadOnly`, `DenyAll`, or a custom implementation.
- The policy runs **inside** the turn, so an interactive policy must be async and
  answerable from another thread/command.
- A denied tool returns an error result; the model can recover and try another path.
