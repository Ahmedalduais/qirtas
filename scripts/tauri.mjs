import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

/**
 * Runs the Tauri CLI with the Rust toolchain on PATH.
 *
 * The CLI shells out to `cargo`, and a terminal (or the editor that spawned it)
 * can keep an environment snapshot from before Rust was installed, so `cargo`
 * is "not found" there even though `%USERPROFILE%\.cargo\bin` is in PATH.
 * Prepending the rustup bin directory here fixes that for every `pnpm tauri …`.
 */
const require = createRequire(import.meta.url);

const env = { ...process.env };
const pathKey =
  Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
const entries = (env[pathKey] ?? "").split(path.delimiter).filter(Boolean);
const cargoBin = path.join(os.homedir(), ".cargo", "bin");

if (existsSync(cargoBin) && !entries.includes(cargoBin)) {
  env[pathKey] = [cargoBin, ...entries].join(path.delimiter);
}

const cliDir = path.dirname(require.resolve("@tauri-apps/cli/package.json"));
const child = spawn(process.execPath, [path.join(cliDir, "tauri.js"), ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
});

child.on("error", (error) => {
  console.error(error);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
