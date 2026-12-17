//! Enforced plan mode.
//!
//! cersei's `EnterPlanMode` only flips a global flag that nothing reads, so the
//! model can still write files while it claims to be planning. This module adds
//! the missing gate: while a session is in plan mode every mutating tool is
//! refused, and `ExitPlanMode` no longer unlocks anything — the user approves
//! the plan from the app first.
//!
//! The UI also switches the permission policy to `read-only` while the mode is
//! on, so the model never even gets an approval prompt for a blocked write.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

use cersei::prelude::async_trait;
use cersei::tools::{Tool, ToolContext, ToolResult};
use serde_json::Value;

static ACTIVE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// Tools that change the workspace. Reads and searches stay available.
const MUTATING: &[&str] = &["Write", "Edit", "MultiEdit", "ApplyPatch", "NotebookEdit"];

pub fn is_active(session_id: &str) -> bool {
    ACTIVE
        .lock()
        .map(|active| active.contains(session_id))
        .unwrap_or(false)
}

pub fn set_active(session_id: &str, active: bool) {
    if let Ok(mut set) = ACTIVE.lock() {
        if active {
            set.insert(session_id.to_string());
        } else {
            set.remove(session_id);
        }
    }
}

pub fn clear(session_id: &str) {
    set_active(session_id, false);
}

/// Wraps the plan tools and blocks every mutating tool while the mode is on.
pub fn wrap(tools: Vec<Box<dyn Tool>>, session_id: &str) -> Vec<Box<dyn Tool>> {
    tools
        .into_iter()
        .map(|tool| {
            let name = tool.name().to_string();
            match name.as_str() {
                "EnterPlanMode" => Box::new(PlanToggle {
                    inner: tool,
                    session_id: session_id.to_string(),
                    enter: true,
                }) as Box<dyn Tool>,
                "ExitPlanMode" => Box::new(PlanToggle {
                    inner: tool,
                    session_id: session_id.to_string(),
                    enter: false,
                }),
                // Named file writers, plus anything self-declared Execute or
                // Dangerous (shell, MCP write tools, authoring tools): plan
                // mode gates by capability, not by a name list that shell and
                // MCP tools would slip past.
                other
                    if MUTATING.contains(&other)
                        || matches!(
                            tool.permission_level(),
                            cersei::tools::PermissionLevel::Execute
                                | cersei::tools::PermissionLevel::Dangerous
                        ) =>
                {
                    Box::new(PlanGuard {
                        inner: tool,
                        session_id: session_id.to_string(),
                    })
                }
                _ => tool,
            }
        })
        .collect()
}

struct PlanGuard {
    inner: Box<dyn Tool>,
    session_id: String,
}

/// The refusal the model receives while planning. `None` means "go ahead".
fn blocked_message(session_id: &str) -> Option<&'static str> {
    is_active(session_id).then_some(
        "Plan mode is active: file changes are blocked. Keep exploring with \
         read-only tools, write the plan as your final message, and stop. The \
         user approves the plan in the app before any edit runs.",
    )
}

#[async_trait]
impl Tool for PlanGuard {
    fn name(&self) -> &str {
        self.inner.name()
    }

    fn description(&self) -> &str {
        self.inner.description()
    }

    fn input_schema(&self) -> Value {
        self.inner.input_schema()
    }

    fn permission_level(&self) -> cersei::tools::PermissionLevel {
        self.inner.permission_level()
    }

    fn category(&self) -> cersei::tools::ToolCategory {
        self.inner.category()
    }

    async fn execute(&self, input: Value, ctx: &ToolContext) -> ToolResult {
        if let Some(message) = blocked_message(&self.session_id) {
            return ToolResult::error(message);
        }
        self.inner.execute(input, ctx).await
    }
}

struct PlanToggle {
    inner: Box<dyn Tool>,
    session_id: String,
    enter: bool,
}

#[async_trait]
impl Tool for PlanToggle {
    fn name(&self) -> &str {
        self.inner.name()
    }

    fn description(&self) -> &str {
        self.inner.description()
    }

    fn input_schema(&self) -> Value {
        self.inner.input_schema()
    }

    fn permission_level(&self) -> cersei::tools::PermissionLevel {
        self.inner.permission_level()
    }

    fn category(&self) -> cersei::tools::ToolCategory {
        self.inner.category()
    }

    async fn execute(&self, input: Value, ctx: &ToolContext) -> ToolResult {
        if self.enter {
            set_active(&self.session_id, true);
            return ToolResult::success(
                "Plan mode is on. Explore with read-only tools, then present the plan as \
                 your final message and stop. File changes stay blocked until the user \
                 approves the plan in the app.",
            );
        }

        // A model that calls ExitPlanMode without ever entering the mode keeps
        // cersei's normal behaviour; otherwise the user decides.
        if !is_active(&self.session_id) {
            return self.inner.execute(input, ctx).await;
        }

        ToolResult::success(
            "Plan mode is still on: the user has to approve the plan in the app. \
             Present the plan now and end your turn; do not try to edit files.",
        )
    }
}

/* ------------------------------------------------------------------ */
/* Command                                                             */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn agent_set_plan_mode(session_id: String, enabled: bool) -> Result<(), String> {
    set_active(&session_id, enabled);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_mode_blocks_mutating_tools_until_cleared() {
        let session = format!("plan-{}", std::process::id());
        clear(&session);
        assert!(blocked_message(&session).is_none());

        set_active(&session, true);
        assert!(blocked_message(&session).is_some());

        clear(&session);
        assert!(blocked_message(&session).is_none());
    }
}
