import type { TKey } from "@/lib/i18n";
import type { PaneNode } from "@/lib/panes";

export type TabKind = "chat" | "terminal" | "file" | "logs" | "settings";

export type Tab = {
  id: string;
  kind: TabKind;
  workspaceId: string;
  sessionId?: string;
  titleKey?: TKey;
  title?: string;
  command?: string;
  path?: string;
  /** 1-based line to reveal when the file tab opens. */
  line?: number;
  /** Split layout for chat/terminal tabs. File tabs have no layout. */
  layout?: PaneNode;
  /** Settings section shown by the settings tab. */
  section?: string;
};
