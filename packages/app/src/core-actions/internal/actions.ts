import type { ActionContext } from "@/actions";

interface CoreActionDefinition {
  id: string;
  title: string;
  context?: ActionContext;
}

/**
 * Every action Alp itself registers. A shortcut, a Command Center row or a
 * button dispatches one of these ids; a mounted surface attaches the handler,
 * and the app shell supplies the `run` for the ones no surface owns.
 */
export const CORE_ACTIONS: readonly CoreActionDefinition[] = [
  // App shell
  { id: "alp/project.open", title: "Open project" },
  { id: "alp/workspace.new", title: "New workspace" },
  { id: "alp/command-center.toggle", title: "Toggle command center" },
  { id: "alp/command-center.files", title: "Search files" },
  { id: "alp/command-center.archived", title: "Show archived" },
  { id: "alp/shortcuts-dialog.toggle", title: "Show keyboard shortcuts" },
  { id: "alp/settings.toggle", title: "Toggle settings" },
  { id: "alp/theme.cycle", title: "Cycle theme" },
  { id: "alp/sidebar.toggle.left", title: "Toggle left sidebar" },
  { id: "alp/sidebar.toggle.right", title: "Toggle right sidebar", context: "workspace" },
  { id: "alp/sidebar.toggle.both", title: "Toggle both sidebars" },
  { id: "alp/workspace.navigate.index", title: "Jump to workspace" },
  { id: "alp/workspace.previous", title: "Previous workspace" },
  { id: "alp/workspace.next", title: "Next workspace" },
  { id: "alp/workspace.switcher.next", title: "Switch to recent workspace" },
  { id: "alp/workspace.switcher.previous", title: "Switch to recent workspace (reverse)" },
  { id: "alp/workspace.project.pick", title: "Switch project" },

  // Workspace
  { id: "alp/workspace.archive", title: "Archive workspace", context: "workspace" },
  { id: "alp/workspace.archive.undo", title: "Undo archive workspace" },
  { id: "alp/workspace.pin", title: "Pin chat", context: "workspace" },
  { id: "alp/workspace.rename", title: "Rename workspace", context: "workspace" },
  { id: "alp/workspace.setup.show", title: "Show setup", context: "workspace" },
  { id: "alp/workspace.focus.toggle", title: "Toggle focus mode", context: "workspace" },

  // Tabs
  { id: "alp/workspace.tab.menu.open", title: "New tab", context: "workspace" },
  { id: "alp/workspace.tab.target.agent", title: "New agent", context: "workspace" },
  { id: "alp/workspace.tab.target.browser", title: "New browser", context: "workspace" },
  { id: "alp/workspace.tab.target.changes", title: "Changes", context: "workspace" },
  { id: "alp/workspace.tab.target.files", title: "Files", context: "workspace" },
  { id: "alp/workspace.terminal.new", title: "New terminal", context: "workspace" },
  { id: "alp/workspace.tab.close-current", title: "Close current tab", context: "workspace" },
  { id: "alp/workspace.tab.reopen-closed", title: "Reopen closed tab", context: "workspace" },
  { id: "alp/workspace.tab.navigate.index", title: "Jump to tab", context: "workspace" },
  { id: "alp/workspace.tab.previous", title: "Previous tab", context: "workspace" },
  { id: "alp/workspace.tab.next", title: "Next tab", context: "workspace" },
  { id: "alp/workspace.tab.open.changes", title: "Open changes", context: "workspace" },
  { id: "alp/workspace.tab.open.files", title: "Open files", context: "workspace" },
  { id: "alp/workspace.tab.open.pull-request", title: "Open pull request", context: "workspace" },
  {
    id: "alp/workspace.tab.open.pull-request.side-pane",
    title: "Open pull request in side pane",
    context: "workspace",
  },
  {
    id: "alp/workspace.tab.open.pull-request.focused-pane",
    title: "Open pull request in focused pane",
    context: "workspace",
  },
  { id: "alp/workspace.tab.rename-current", title: "Rename tab", context: "workspace" },
  { id: "alp/workspace.tab.reload-current", title: "Reload agent", context: "workspace" },
  {
    id: "alp/workspace.tab.copy-resume-command",
    title: "Copy resume command",
    context: "workspace",
  },
  { id: "alp/workspace.tab.copy-id", title: "Copy id", context: "workspace" },
  { id: "alp/workspace.tab.copy-file-path", title: "Copy file path", context: "workspace" },
  { id: "alp/workspace.tab.reveal-in-files", title: "Reveal in files", context: "workspace" },
  { id: "alp/workspace.tab.close-left", title: "Close tabs to the left", context: "workspace" },
  { id: "alp/workspace.tab.close-right", title: "Close tabs to the right", context: "workspace" },
  { id: "alp/workspace.tab.close-others", title: "Close other tabs", context: "workspace" },

  // Panes
  { id: "alp/workspace.pane.split.right", title: "Split pane right", context: "workspace" },
  { id: "alp/workspace.pane.split.down", title: "Split pane down", context: "workspace" },
  { id: "alp/workspace.pane.focus.left", title: "Focus pane left", context: "workspace" },
  { id: "alp/workspace.pane.focus.right", title: "Focus pane right", context: "workspace" },
  { id: "alp/workspace.pane.focus.up", title: "Focus pane up", context: "workspace" },
  { id: "alp/workspace.pane.focus.down", title: "Focus pane down", context: "workspace" },
  { id: "alp/workspace.pane.move-tab.left", title: "Move tab left", context: "workspace" },
  { id: "alp/workspace.pane.move-tab.right", title: "Move tab right", context: "workspace" },
  { id: "alp/workspace.pane.move-tab.up", title: "Move tab up", context: "workspace" },
  { id: "alp/workspace.pane.move-tab.down", title: "Move tab down", context: "workspace" },
  { id: "alp/workspace.pane.close", title: "Close pane", context: "workspace" },

  // Composer
  { id: "alp/agent.interrupt", title: "Interrupt agent", context: "agent" },
  { id: "alp/message-input.focus", title: "Focus message input", context: "agent" },
  { id: "alp/message-input.model-toggle", title: "Toggle model picker", context: "agent" },
  { id: "alp/message-input.effort-cycle", title: "Cycle effort", context: "agent" },
  { id: "alp/message-input.mode-cycle", title: "Cycle agent mode", context: "agent" },
  { id: "alp/message-input.voice-toggle", title: "Toggle voice mode", context: "agent" },
  { id: "alp/message-input.voice-mute-toggle", title: "Mute voice mode", context: "agent" },
  { id: "alp/message-input.dictation-toggle", title: "Start/stop dictation", context: "agent" },
  { id: "alp/message-input.dictation-confirm", title: "Confirm dictation", context: "agent" },
];
