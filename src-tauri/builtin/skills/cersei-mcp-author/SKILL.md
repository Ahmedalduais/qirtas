---
name: cersei-mcp-author
description: Configure stdio MCP servers for cersei 0.2.6 and this app's bridge. Load when adding, debugging, or documenting an MCP server.
---

# MCP servers in cersei 0.2.6

## Transport

Only **stdio** is implemented. There is no SSE/HTTP client. For a remote server, run a
local stdio bridge (for example `npx -y mcp-remote <url>`) and point the app at it.

## Server config

```json
{
  "name": "filesystem",
  "transport": "stdio",
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:\\work"],
  "env": {}
}
```

- `command` must be on `PATH` or absolute.
- `args` is argv, not a shell string. Quoting and globs are not interpreted.
- `env` is merged into the child environment; never put API keys in a profile or a
  committed file. Prefer the app's keyring or the user's environment.
- One server = one process. A crashed or slow server must not block the first model
  call; the app connects lazily with an 8–15s timeout.

## This app's bridge

- `AgentBuilder::mcp_server()` is accepted then ignored in 0.2.6 (`mcp_manager: None`).
- The app connects with `McpClient::connect` and wraps every tool in a `McpTool`.
- Tool names are exposed as `<server>__<tool>` to avoid collisions.
- MCP tools are treated as `Execute`, so `ask` policy shows an approval.
- Enabled servers are stored in Settings → MCP & Skills (`cersei-mcp-servers` in
  `localStorage`); secrets stay out of that JSON.
- A failed server is skipped for the session; the app logs the error.

## Debugging

1. Run the exact `command` + `args` in a terminal; it must speak JSON-RPC on stdio.
2. Check stderr — most servers log startup errors there.
3. Verify the tool list with the app's "test" action (`mcp_probe`).
4. If a tool is missing, confirm the server advertises it in `tools/list`.
5. Timeouts usually mean the process is waiting for input or a missing runtime.

## Safety

- Filesystem servers should be scoped to the workspace, not the home directory.
- Database/GitHub/cloud servers can mutate remote state; keep policy `ask`.
- Do not auto-approve MCP tools in an agent profile.
