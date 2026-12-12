import { AgentChatView } from "@/components/chat/AgentChatView";

type ChatViewProps = {
  tabId: string;
  sessionId?: string;
  workspacePath: string;
  agentId?: string;
  onAgentChange?: (id: string) => void;
  minimal?: boolean;
  workspaces?: { id: string; name: string }[];
  activeWorkspaceId?: string;
  onWorkspaceChange?: (id: string) => void;
  onNewWorkspace?: () => void;
};

/**
 * A chat pane. The Rust runtime is the only backend: outside Tauri there is
 * nothing to talk to, so the view shows its own disconnected state instead of
 * replaying a scripted transcript.
 */
export function ChatView(props: ChatViewProps) {
  return <AgentChatView {...props} />;
}
