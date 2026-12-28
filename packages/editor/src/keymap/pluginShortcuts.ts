import { normalizeHotkey, parseShortcut, type Binding, type Platform } from '@shaulavo/hotkeys'
import type { PluginCommandDeclaration } from '../editor/commands'

export type ShortcutConflictDiagnostic = {
  readonly code: 'SHORTCUT_CONFLICT'
  readonly shortcut: string
  readonly commands: readonly string[]
  readonly fix: string
}

/** Compare platform-resolved strokes, including aliases and every stroke of a chord. */
function canonicalShortcut(keys: string, platform: Platform): string {
  const shortcut = parseShortcut(keys)
  if (!shortcut.ok) throw new Error(`Invalid shortcut "${keys}": ${shortcut.errors[0]?.message}`)
  return shortcut.value
    .map((stroke) => normalizeHotkey(stroke, { mode: 'resolved', platform }))
    .join(' ')
}

export function pluginShortcuts(commands: readonly PluginCommandDeclaration[], platform: Platform) {
  const groups = new Map<string, Set<string>>()
  for (const command of commands) {
    if (command.shortcut === undefined) continue
    const keys = canonicalShortcut(command.shortcut, platform)
    const owners = groups.get(keys) ?? new Set<string>()
    owners.add(command.id)
    groups.set(keys, owners)
  }
  const bindings: Binding[] = []
  const conflicts: ShortcutConflictDiagnostic[] = []
  for (const [shortcut, owners] of groups) {
    const ids = Array.from(owners).toSorted()
    if (ids.length === 1) {
      bindings.push({
        keys: shortcut,
        command: ids[0]!,
        context: 'Editor && !EditorWidget',
        source: 'pack',
      })
      continue
    }
    conflicts.push({
      code: 'SHORTCUT_CONFLICT',
      shortcut,
      commands: ids,
      fix: 'Choose a command in keymap.bindings or change one of the plugin shortcuts.',
    })
  }
  return { bindings, conflicts }
}
