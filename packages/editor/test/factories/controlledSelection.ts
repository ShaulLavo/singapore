import type { DocumentSessionApplyEditsOptions, TextEdit } from '@singapore-editor/core'

type CallbackEditor = {
  setText(text: string): void
  setSelection(offset: number): void
  edit(edit: TextEdit, options: DocumentSessionApplyEditsOptions): void
  onDidTransaction(listener: () => void): { dispose(): void }
  getBufferSession(): { setSelection(offset: number): void } | null
}

export const queuedSelectionCases = [
  ['editor move', 'xyalpha'],
  ['session move', 'xyalpha'],
  ['edit and move', 'xyalpha!'],
  ['move on commit', 'xyalpha語'],
  ['commit alone', 'axyha語'],
] as const

export function beforeCompositionEnds(
  editor: CallbackEditor,
  action: (typeof queuedSelectionCases)[number][0],
): string {
  if (action === 'editor move') editor.setSelection(0)
  if (action === 'session move') editor.getBufferSession()!.setSelection(0)
  if (action === 'edit and move')
    editor.edit({ from: 5, to: 5, text: '!' }, { selection: { anchor: 0 } })
  if (action === 'move on commit') {
    const once = editor.onDidTransaction(() => {
      once.dispose()
      editor.setSelection(0)
    })
    return '語'
  }
  return action === 'commit alone' ? '語' : ''
}

export const selectionCallbacks = [
  ['transaction during shrink', 'xabcde'],
  ['transaction during expansion', 'xabcde'],
  ['edit during expansion', 'xabcde!'],
  ['replacement during expansion', 'bravox'],
] as const

/** The host shrinks alpha to a and then expands it to abcde without changing [1, 3]. */
export function selectionCallback(action: (typeof selectionCallbacks)[number][0]) {
  let target: CallbackEditor | undefined
  return {
    attach(editor: CallbackEditor) {
      if (!action.startsWith('transaction')) {
        target = editor
        return
      }
      let remaining = action === 'transaction during shrink' ? 1 : 2
      editor.onDidTransaction(() => {
        if (--remaining === 0) editor.setSelection(0)
      })
    },
    onChange(state: { length: number }) {
      if (!target || state.length !== 5) return
      const editor = target
      target = undefined
      if (action === 'replacement during expansion') return editor.setText('bravo')
      editor.edit({ from: 5, to: 5, text: '!' }, { selection: { anchor: 0 } })
    },
  }
}
