import type { TKey } from "@/lib/i18n";
import type { PaneNode } from "@/lib/panes";

export type TabKind = "chat" | "terminal" | "logs" | "settings";

export type Tab = {
  id: string;
  kind: TabKind;
  workspaceId: string;
  sessionId?: string;
  titleKey?: TKey;
  title?: string;
  command?: string;
  /** Split layout for chat/terminal tabs. */
  layout?: PaneNode;
  /** Settings section shown by the settings tab. */
  section?: string;
};

/**
 * A file opened inside the large files sidebar. Files are not main tabs:
 * they live in the sidebar's own tab strip and viewer, leaving the top tab
 * bar and the central pane for chats, terminals, logs and settings.
 */
export type OpenFile = {
  workspaceId: string;
  path: string;
  /** 1-based line to reveal when the file opens. */
  line?: number;
};
