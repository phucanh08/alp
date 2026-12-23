import { whenMatchesPlatform, type DisplayPlatform, type EffectiveKeybinding } from "@/keyboard";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { chordStringToShortcutKeys } from "@/keyboard/shortcut-string";

interface ShortcutRowDefinition {
  actionId: string;
  labelKey: string;
  noteKey?: string;
}

interface ShortcutSectionDefinition {
  id: string;
  titleKey: string;
  rows: readonly ShortcutRowDefinition[];
}

/**
 * Settings → Shortcuts and the shortcuts dialog, in display order: sections
 * most-reached-for first, and in each section the shortcut someone opens the
 * sheet to find at the top.
 */
const SHORTCUT_SECTIONS: readonly ShortcutSectionDefinition[] = [
  {
    id: "general",
    titleKey: "settings.shortcuts.sections.general",
    rows: [
      {
        actionId: "alp/command-center.toggle",
        labelKey: "settings.shortcuts.help.toggleCommandCenter",
      },
      { actionId: "alp/command-center.files", labelKey: "settings.shortcuts.help.searchFiles" },
      {
        actionId: "alp/command-center.archived",
        labelKey: "settings.shortcuts.help.showArchived",
      },
      {
        actionId: "alp/shortcuts-dialog.toggle",
        labelKey: "settings.shortcuts.help.showKeyboardShortcuts",
        noteKey: "settings.shortcuts.helpNotes.showKeyboardShortcuts",
      },
      { actionId: "alp/settings.toggle", labelKey: "settings.shortcuts.help.toggleSettings" },
      { actionId: "alp/theme.cycle", labelKey: "settings.shortcuts.help.cycleTheme" },
    ],
  },
  {
    id: "workspaces",
    titleKey: "settings.shortcuts.sections.workspaces",
    rows: [
      { actionId: "alp/project.open", labelKey: "settings.shortcuts.help.openProject" },
      { actionId: "alp/workspace.new", labelKey: "settings.shortcuts.help.newWorkspace" },
      {
        actionId: "alp/workspace.switcher.next",
        labelKey: "settings.shortcuts.help.switchRecentWorkspace",
      },
      {
        actionId: "alp/workspace.switcher.previous",
        labelKey: "settings.shortcuts.help.switchRecentWorkspaceReverse",
      },
      {
        actionId: "alp/workspace.navigate.index",
        labelKey: "settings.shortcuts.help.jumpToWorkspace",
      },
      {
        actionId: "alp/workspace.previous",
        labelKey: "settings.shortcuts.help.previousWorkspace",
      },
      { actionId: "alp/workspace.next", labelKey: "settings.shortcuts.help.nextWorkspace" },
      { actionId: "alp/workspace.pin", labelKey: "settings.shortcuts.help.pinChat" },
      { actionId: "alp/workspace.archive", labelKey: "settings.shortcuts.help.archiveWorkspace" },
      {
        actionId: "alp/workspace.archive.undo",
        labelKey: "settings.shortcuts.help.undoArchiveWorkspace",
      },
    ],
  },
  {
    id: "tabs-panes",
    titleKey: "settings.shortcuts.sections.tabsPanes",
    rows: [
      { actionId: "alp/workspace.tab.menu.open", labelKey: "settings.shortcuts.help.newTab" },
      { actionId: "alp/workspace.tab.target.agent", labelKey: "workspace.tabs.actions.newAgent" },
      { actionId: "alp/workspace.terminal.new", labelKey: "settings.shortcuts.help.newTerminal" },
      {
        actionId: "alp/workspace.tab.target.browser",
        labelKey: "workspace.tabs.actions.newBrowser",
      },
      {
        actionId: "alp/workspace.tab.target.changes",
        labelKey: "workspace.tabs.actions.changes",
      },
      { actionId: "alp/workspace.tab.target.files", labelKey: "workspace.tabs.actions.files" },
      {
        actionId: "alp/workspace.tab.close-current",
        labelKey: "settings.shortcuts.help.closeCurrentTab",
      },
      {
        actionId: "alp/workspace.tab.reopen-closed",
        labelKey: "settings.shortcuts.help.reopenClosedTab",
      },
      {
        actionId: "alp/workspace.tab.navigate.index",
        labelKey: "settings.shortcuts.help.jumpToTab",
      },
      { actionId: "alp/workspace.tab.previous", labelKey: "settings.shortcuts.help.previousTab" },
      { actionId: "alp/workspace.tab.next", labelKey: "settings.shortcuts.help.nextTab" },
      {
        actionId: "alp/workspace.pane.split.right",
        labelKey: "settings.shortcuts.help.splitPaneRight",
      },
      {
        actionId: "alp/workspace.pane.split.down",
        labelKey: "settings.shortcuts.help.splitPaneDown",
      },
      {
        actionId: "alp/workspace.pane.focus.left",
        labelKey: "settings.shortcuts.help.focusPaneLeft",
      },
      {
        actionId: "alp/workspace.pane.focus.right",
        labelKey: "settings.shortcuts.help.focusPaneRight",
      },
      {
        actionId: "alp/workspace.pane.focus.up",
        labelKey: "settings.shortcuts.help.focusPaneUp",
      },
      {
        actionId: "alp/workspace.pane.focus.down",
        labelKey: "settings.shortcuts.help.focusPaneDown",
      },
      {
        actionId: "alp/workspace.pane.move-tab.left",
        labelKey: "settings.shortcuts.help.moveTabLeft",
      },
      {
        actionId: "alp/workspace.pane.move-tab.right",
        labelKey: "settings.shortcuts.help.moveTabRight",
      },
      {
        actionId: "alp/workspace.pane.move-tab.up",
        labelKey: "settings.shortcuts.help.moveTabUp",
      },
      {
        actionId: "alp/workspace.pane.move-tab.down",
        labelKey: "settings.shortcuts.help.moveTabDown",
      },
      { actionId: "alp/workspace.pane.close", labelKey: "settings.shortcuts.help.closePane" },
    ],
  },
  {
    id: "layout",
    titleKey: "settings.shortcuts.sections.layout",
    rows: [
      {
        actionId: "alp/sidebar.toggle.left",
        labelKey: "settings.shortcuts.help.toggleLeftSidebar",
      },
      {
        actionId: "alp/sidebar.toggle.right",
        labelKey: "settings.shortcuts.help.toggleRightSidebar",
      },
      {
        actionId: "alp/sidebar.toggle.both",
        labelKey: "settings.shortcuts.help.toggleBothSidebars",
      },
      {
        actionId: "alp/workspace.focus.toggle",
        labelKey: "settings.shortcuts.help.toggleFocusMode",
      },
    ],
  },
  {
    id: "agent-input",
    titleKey: "settings.shortcuts.sections.agentInput",
    rows: [
      {
        actionId: "alp/message-input.focus",
        labelKey: "settings.shortcuts.help.focusMessageInput",
      },
      {
        actionId: "alp/message-input.model-toggle",
        labelKey: "settings.shortcuts.help.toggleModelPicker",
      },
      {
        actionId: "alp/message-input.effort-cycle",
        labelKey: "settings.shortcuts.help.cycleEffort",
      },
      {
        actionId: "alp/message-input.mode-cycle",
        labelKey: "settings.shortcuts.help.cycleAgentMode",
      },
      {
        actionId: "alp/message-input.voice-toggle",
        labelKey: "settings.shortcuts.help.toggleVoiceMode",
      },
      {
        actionId: "alp/message-input.dictation-toggle",
        labelKey: "settings.shortcuts.help.startStopDictation",
      },
      { actionId: "alp/agent.interrupt", labelKey: "settings.shortcuts.help.interruptAgent" },
      {
        actionId: "alp/message-input.voice-mute-toggle",
        labelKey: "settings.shortcuts.help.muteUnmuteVoiceMode",
      },
    ],
  },
];

export interface ShortcutRow {
  /**
   * The action id for the action's first binding on this platform; the action
   * id and the binding id for any further one. `#` cannot appear in an action
   * id, so no row's id is another action's.
   */
  id: string;
  label: string;
  note?: string;
  /** The binding a rebind edits. An action with several bindings here has a row for each. */
  binding: EffectiveKeybinding;
  /** The keys that fire it, or `null` when the user unassigned it. */
  chord: ShortcutKey[][] | null;
}

export interface ShortcutSection {
  id: string;
  title: string;
  rows: ShortcutRow[];
}

/** A section listed after core's, such as one per plugin, with its text resolved. */
export interface ShortcutSectionInput {
  id: string;
  title: string;
  rows: readonly { actionId: string; label: string }[];
}

function rowsFor(
  definition: { actionId: string; label: string; note?: string },
  bindings: readonly EffectiveKeybinding[],
  platform: DisplayPlatform,
  alternateLabel: string,
): ShortcutRow[] {
  const rows: ShortcutRow[] = [];
  for (const binding of bindings) {
    if (binding.actionId !== definition.actionId || !whenMatchesPlatform(binding.when, platform)) {
      continue;
    }
    const isAlternate = rows.length > 0;
    const row: ShortcutRow = {
      id: isAlternate ? `${definition.actionId}#${binding.id}` : definition.actionId,
      // Two rows with one label read as two different actions with the same name.
      label: isAlternate ? `${definition.label} (${alternateLabel})` : definition.label,
      binding,
      chord: binding.parsedChord.length === 0 ? null : chordStringToShortcutKeys(binding.combo),
    };
    if (definition.note) row.note = definition.note;
    rows.push(row);
  }
  return rows;
}

/**
 * The shortcut sections for this platform: core's, then `sections` in order. A
 * row with no binding here is left out, and so is a section left empty.
 */
export function buildShortcutSections(input: {
  bindings: readonly EffectiveKeybinding[];
  platform: DisplayPlatform;
  translate: (key: string) => string;
  sections?: readonly ShortcutSectionInput[];
}): ShortcutSection[] {
  const { bindings, platform, translate } = input;
  const core: ShortcutSectionInput[] = SHORTCUT_SECTIONS.map((section) => ({
    id: section.id,
    title: translate(section.titleKey),
    rows: section.rows.map((row) => ({
      actionId: row.actionId,
      label: translate(row.labelKey),
      ...(row.noteKey ? { note: translate(row.noteKey) } : {}),
    })),
  }));
  const alternateLabel = translate("settings.shortcuts.alternateShortcut");
  return [...core, ...(input.sections ?? [])].flatMap((section) => {
    const rows = section.rows.flatMap((row) => rowsFor(row, bindings, platform, alternateLabel));
    return rows.length > 0 ? [{ id: section.id, title: section.title, rows }] : [];
  });
}
