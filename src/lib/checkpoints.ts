import { invoke } from "@tauri-apps/api/core";
import { isNativeFs } from "@/lib/fs";

/**
 * Pre-write snapshots recorded by the Rust runtime. A "turn" is one prompt the
 * user sent; restoring it rewinds every file the agent touched during it.
 */
export type CheckpointFile = {
  path: string;
  /** Path relative to the workspace, with `/` separators. */
  relative: string;
  /** False when the agent created the file. */
  existed: boolean;
  /** True when the old bytes were binary or too large to keep. */
  skipped: boolean;
  size: number;
  backup?: string;
};

export type CheckpointTurn = {
  turnId: string;
  createdAt: number;
  prompt: string;
  files: CheckpointFile[];
};

export type CheckpointDiff = {
  path: string;
  existed: boolean;
  binary: boolean;
  oldContent: string;
  newContent: string;
};

export type RestoreReport = {
  restored: number;
  skipped: string[];
};

export async function listCheckpoints(
  sessionId: string,
): Promise<CheckpointTurn[]> {
  if (!isNativeFs) return [];
  return invoke<CheckpointTurn[]>("checkpoints_list", { sessionId });
}

export async function readCheckpoint(
  sessionId: string,
  turnId: string,
  path: string,
): Promise<CheckpointDiff> {
  return invoke<CheckpointDiff>("checkpoints_read", { sessionId, turnId, path });
}

export async function restoreCheckpoint(
  sessionId: string,
  turnId: string,
): Promise<RestoreReport> {
  return invoke<RestoreReport>("checkpoints_restore", { sessionId, turnId });
}

export async function removeCheckpoint(
  sessionId: string,
  turnId: string,
): Promise<void> {
  if (!isNativeFs) return;
  await invoke("checkpoints_remove", { sessionId, turnId });
}
