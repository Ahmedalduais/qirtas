# Contributing to Qirtas

Thanks for taking the time to help. Small, focused pull requests are the easiest
to review and merge.

## Setup

```bash
pnpm install
pnpm tauri dev
```

You need Node.js 20+, pnpm, a stable Rust toolchain with the MSVC toolchain on
Windows, and WebView2 (already present on current Windows releases).

## Before you open a pull request

Run the same checks as CI:

```bash
pnpm exec tsc --noEmit
pnpm exec vite build
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

## Guidelines

- Keep the change scoped to one problem; unrelated refactors belong in their own
  pull request.
- Match the style of the file you are editing. Rust is formatted with rustfmt,
  TypeScript with the settings already in `tsconfig.json`.
- Add a test for behaviour you change. Rust tests live next to the code they
  cover; the agent runtime and file tools have the most coverage.
- Every user-facing string goes through `src/lib/i18n.tsx` **in both English and
  Arabic**. A key missing from either dictionary fails the type-check.
- Never commit API keys, session transcripts, `.grafeo` memory files or anything
  from `%APPDATA%`. The `.gitignore` covers the usual paths; check `git status`
  before committing.
- Storage keys that start with `cersei-` are kept on purpose: renaming them
  would wipe the settings of existing installs.

## Commit messages

Use a short imperative subject, optionally with a scope:

```
fix(agent): keep the queued turn when a pane is reopened
docs: explain the memory layers
```

## Reporting bugs

Open an issue with the Qirtas version, your operating system, the provider you
used (never the key), and the steps that reproduce the problem. Logs from
Settings → Logs are usually enough to diagnose a failed turn.
