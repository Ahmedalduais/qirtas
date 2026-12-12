# Third-party notices

Qirtas is MIT licensed (see `LICENSE`). It builds on open-source work that
keeps its own copyright and license terms.

## Cersei

The agent runtime, provider clients, MCP client, memory backends and tool
primitives come from **Cersei**, a modular Rust SDK for building coding agents:

- <https://github.com/pacifio/cersei>
- Copyright (c) Adib Mohsin
- MIT License

Three crates are vendored under `src-tauri/vendor/` because Qirtas carries small
patches that are not in the published releases:

| Crate             | Patch                                                        |
| ----------------- | ------------------------------------------------------------ |
| `cersei-provider` | reasoning deltas for Gemini/OpenAI and custom request headers |
| `cersei-mcp`      | keeps the server's stderr so a broken bridge explains itself  |
| `cersei-agent`    | benchmark nudges only in benchmark mode, larger tool results  |

The patched files remain under the same MIT terms as the upstream project.

## Other dependencies

Rust dependencies are recorded in `src-tauri/Cargo.lock`; frontend dependencies
in `pnpm-lock.yaml`. Each package keeps the license declared in its own
manifest. Run `cargo metadata` or `pnpm licenses list` for the full set.
