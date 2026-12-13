<p align="center">
  <img src="branding/qirtas-lockup.jpg" width="340" alt="Qirtas" />
</p>

<h1 align="center">Qirtas</h1>

<p align="center">
  A local-first AI coding agent for the desktop. Bring your own key, keep your
  code and conversations on your machine.
</p>

<p align="center">
  <a href="https://github.com/Ahmedalduais/qirtas/actions/workflows/ci.yml"><img
     alt="CI" src="https://github.com/Ahmedalduais/qirtas/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="https://github.com/Ahmedalduais/qirtas/releases/latest"><img
     alt="Latest release" src="https://img.shields.io/github/v/release/Ahmedalduais/qirtas?style=flat-square&amp;color=6e7fd6" /></a>
  <a href="LICENSE"><img
     alt="MIT license" src="https://img.shields.io/github/license/Ahmedalduais/qirtas?style=flat-square&amp;color=6e7fd6" /></a>
  <img alt="Windows, macOS and Linux"
       src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-6e7fd6?style=flat-square" />
  <img alt="Rust"
       src="https://img.shields.io/badge/Rust-1.99-6e7fd6?style=flat-square&amp;logo=rust&amp;logoColor=white" />
  <img alt="Tauri 2"
       src="https://img.shields.io/badge/Tauri-2-6e7fd6?style=flat-square&amp;logo=tauri&amp;logoColor=white" />
  <img alt="React 19"
       src="https://img.shields.io/badge/React-19-6e7fd6?style=flat-square&amp;logo=react&amp;logoColor=white" />
</p>

Qirtas runs a coding agent next to your workspace: it reads and edits files,
runs commands, calls MCP tools, loads skills, and remembers what matters between
sessions. The whole app is a Tauri 2 shell around a React 19 UI and the Cersei
agent SDK in Rust.

<p align="center">
  <img src="branding/qirtas-preview.gif" width="900"
       alt="Qirtas in action: a chat turn with a file diff and tasks, the command palette, providers, agent profiles and MCP servers" />
</p>

## Install

Download the latest installer from the
[Releases page](https://github.com/Ahmedalduais/qirtas/releases/latest):

- **Windows** — `Qirtas_*_x64-setup.exe`. The build is unsigned, so SmartScreen
  may ask you to confirm the publisher.
- **macOS (Apple silicon)** — `Qirtas_*_aarch64.dmg`. Right-click the app and
  choose **Open** the first time because it is not notarised.
- **Linux** — `Qirtas_*_amd64.AppImage` (`chmod +x` then run) or
  `Qirtas_*_amd64.deb` (`sudo apt install ./Qirtas_*_amd64.deb`).

Then open **Settings → Providers** and add a key, or point Qirtas at a local
Ollama server.

## Features

- **Multiple agents in parallel** — split the window into panes and give each one
  its own provider, model and instructions; save your own agent profiles too.
- **Arabic and RTL** — the whole interface flips to right-to-left for Arabic, and
  the agent answers in Arabic, English, or whichever language you write in.
- **Any provider** — Google Gemini, OpenAI-compatible endpoints (Grok, OpenKilo,
  local servers), Ollama, or a custom base URL with custom headers.
- **MCP servers** — add local `stdio` servers or remote SSE/HTTP endpoints; their
  tools appear on the next turn.
- **Skills** — Claude-style `SKILL.md` folders from the workspace, `~/.claude`,
  `.agents/skills` and custom roots.
- **Memory you control** — per agent choose `full` (graph + flat notes +
  `CLAUDE.md`), graph only in one `.grafeo` file, flat `MEMORY.md` notes, a
  custom directory, or off.
- **Prompt composition** — each agent decides whether its instructions merge with
  the shared base, append to it, or replace it, and which tools, MCP servers,
  skills and limits it may use.
- **Checkpoints** — every turn that writes files keeps a pre-edit snapshot, so you
  can inspect a turn or put the files back.
- **Sessions and backups** — browse and rename past sessions, export them all as
  Markdown, and back up or restore every setting in one click.
- **Built-in terminal and editor** — real PTY panes, file tree, diffs and checkpoints.
- **Plan mode** — a read-only pass before any edit, enforced in Rust, not just in
  the prompt.
- **Attachments** — images and PDFs are sent to the model as content blocks; text
  files are folded into the prompt.

## Where your data lives

Qirtas is local-first. Nothing leaves the machine except the requests you send to
the provider you configured and the MCP servers you enable.

| What | Where |
| --- | --- |
| Layout, workspaces, drafts, preferences, provider settings | WebView local storage — on Windows `%LOCALAPPDATA%\app.qirtas.desktop\EBWebView\Default\Local Storage`, on macOS/Linux the WebView data directory for `app.qirtas.desktop` |
| API keys, when **Store key in the OS credential manager** is on | Windows Credential Manager, macOS Keychain, or the Linux Secret Service, service `cersei-desktop` |
| Session transcripts (JSONL) | `%APPDATA%\app.qirtas.desktop\sessions\` |
| Checkpoints (pre-edit snapshots) | `%APPDATA%\app.qirtas.desktop\checkpoints\<session>\<turn>\` |
| Agent profiles | `%APPDATA%\app.qirtas.desktop\agents\<id>.json` |
| MCP servers and their tool cache | `%APPDATA%\app.qirtas.desktop\mcp\servers.json` and `cache.json` |
| Agent memory (graph backend) | `<workspace>/.qirtas/memory.grafeo` |
| Flat memory | `~/.claude/projects/<sanitised-workspace-path>/memory/` by default, or the folder chosen in Settings → Agents → Memory |

On macOS and Linux, replace the `%APPDATA%\app.qirtas.desktop` prefix with
`~/Library/Application Support/app.qirtas.desktop` or
`~/.local/share/app.qirtas.desktop`. The credential service keeps its original
name so keys stored by earlier builds survive upgrades. Settings → Data can back
up the whole lot, export every session as Markdown, or delete it.

## Requirements

- Node.js 20+ and pnpm
- Rust (stable) with the MSVC toolchain
- WebView2 (bundled with current Windows releases)

## Development

```bash
pnpm install
pnpm tauri dev
```

`pnpm dev` starts the Vite server alone; Tauri injects the native APIs.

## Checks

```bash
pnpm build                          # TypeScript + production frontend build
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

The two live probes (Kilo model catalogue and a real ConPTY round-trip) are
opt-in because they need network access or an interactive desktop session:

```bash
# Windows PowerShell
$env:CERSEI_LIVE_TESTS = "1"
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

## Production build

```bash
pnpm tauri build
```

The release profile uses fat LTO, one codegen unit, size-oriented optimisation,
symbol stripping and `panic = "abort"`. The shell is split so settings, file
preview, logs, the session browser and xterm only load when first opened.

Build output:

- Windows executable: `src-tauri/target/release/qirtas.exe`
- NSIS installer: `src-tauri/target/release/bundle/nsis/`

## Layout

- `src/` — React UI (chat, panes, settings, terminal)
- `src-tauri/src/` — Rust backend (agent runtime, MCP store, files, sessions,
  terminal, providers)
- `src-tauri/vendor/` — patched `cersei-provider`, `cersei-mcp` and
  `cersei-agent` crates
- `branding/` — the app mark and lockup; `pnpm tauri icon branding/qirtas-mark.png`
  regenerates every platform icon

## Acknowledgements

Qirtas builds on open-source work; links are attribution, not endorsement by
those projects.

- [Cersei](https://github.com/pacifio/cersei) — the agent runtime, provider
  clients, MCP client and memory backends
- [Tauri](https://github.com/tauri-apps/tauri) — the desktop shell
- [React](https://github.com/facebook/react) and [Vite](https://github.com/vitejs/vite)
- [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss),
  [Base UI](https://github.com/mui/base-ui) and
  [shadcn/ui](https://github.com/shadcn-ui/ui)
- [Phosphor Icons](https://github.com/phosphor-icons/react)
- [xterm.js](https://github.com/xtermjs/xterm.js) — terminal panes
- [Rust](https://github.com/rust-lang/rust) and the crates in
  `src-tauri/Cargo.lock`

## License

MIT — see [LICENSE](LICENSE). Third-party notices are in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
