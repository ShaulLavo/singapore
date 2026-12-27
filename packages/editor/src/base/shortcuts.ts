import { detectPlatform, matchesKeyboardEvent, parseHotkey, type Hotkey } from '@shaulavo/hotkeys'
import type { EditorPluginContext, EditorPlugin } from './types'

export type Shortcut = {
  readonly key: Hotkey
  readonly run: (editor: EditorPluginContext, event: KeyboardEvent) => boolean | void
}

export const defaultShortcuts: readonly Shortcut[] = [
  { key: 'Mod+Z', run: (editor) => editor.undo() },
  { key: 'Mod+Shift+Z', run: (editor) => editor.redo() },
  { key: 'Control+Y', run: (editor) => editor.redo() },
  { key: 'Mod+Shift+[', run: (editor) => editor.dispatchCommand('fold') },
  { key: 'Mod+Shift+]', run: (editor) => editor.dispatchCommand('unfold') },
  { key: 'Mod+Alt+ArrowUp', run: (editor) => editor.dispatchCommand('addCursorAbove') },
  { key: 'Mod+Alt+ArrowDown', run: (editor) => editor.dispatchCommand('addCursorBelow') },
  { key: 'Escape', run: (editor) => editor.dispatchCommand('clearSecondarySelections') },
]

export function shortcuts(bindings: readonly Shortcut[] = defaultShortcuts): EditorPlugin {
  return {
    name: 'shortcuts',
    activate(editor) {
      const platform = detectPlatform()
      const keys = bindings.map(({ key, run }) => ({ key: parseHotkey(key, platform), run }))
      return {
        keydown(event) {
          return keys.some(
            ({ key, run }) =>
              matchesKeyboardEvent(event, key, platform) && run(editor, event) !== false,
          )
        },
      }
    },
  }
}
