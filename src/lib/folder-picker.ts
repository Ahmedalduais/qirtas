import { isNativeFs } from "@/lib/fs";

/**
 * Native OS folder picker. Returns `null` in the browser preview (or when the
 * user cancels), so callers can fall back to the manual dialog.
 */
export async function pickFolder(title?: string): Promise<string | null> {
  if (!isNativeFs) return null;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({ directory: true, multiple: false, title });
    return typeof selected === "string" && selected.length > 0 ? selected : null;
  } catch {
    return null;
  }
}
