import type { DocumentSessionApplyEditsOptions, TextEdit } from '@singapore-editor/core'

type CallbackEditor = {
  setText(text: string): void
  setSelection(offset: number): void
  edit(edit: TextEdit, options: DocumentSessionApplyEditsOptions): void
  onDidTransaction(listener: () => void): { dispose(): void }
  getBufferSession(): { setSelection(offset: number): void } | null
}

export const cancelledLoadCases = [
  ['unchanged', { anchor: 2, head: 4 }, { anchorOffset: 5, headOffset: 5 }],
  ['changed', { anchor: 1, head: 2 }, { anchorOffset: 1, headOffset: 2 }],
  ['released and reissued', { anchor: 2, head: 4 }, { anchorOffset: 2, headOffset: 4 }],
] as const

export const queuedSelectionCases = [
  ['editor move', 'xyalpha'],
  ['session move', 'xyalpha'],
  ['edit and move', 'xyalpha!'],
  ['move on commit', 'xyalpha語'],
  ['commit alone', 'axyha語'],
  ['language callback', 'xyalpha'],
  ['text callback', 'xyalpha!'],
  ['transaction callback', 'xyalpha!'],
] as const

type QueuedAction = (typeof queuedSelectionCases)[number][0]

export function queuedUpdate(action: QueuedAction) {
  const edit = action === 'text callback' || action === 'transaction callback'
  let target: CallbackEditor | undefined
  return {
    initial: edit ? { text: 'alpha' } : { defaultText: 'alpha' },
    next: edit ? { text: 'alpha!' } : { defaultText: 'alpha', languageId: 'plaintext' },
    arm(editor: CallbackEditor) {
      if (action === 'language callback' || action === 'text callback') target = editor
      if (action !== 'transaction callback') return
      const once = editor.onDidTransaction(() => {
        once.dispose()
        editor.getBufferSession()!.setSelection(0)
      })
    },
    onChange(state: { length: number; languageId: string | null }) {
      if (!target || (edit ? state.length !== 6 : state.languageId !== 'plaintext')) return
      target.getBufferSession()!.setSelection(0)
      target = undefined
    },
  }
}

export function beforeCompositionEnds(editor: CallbackEditor, action: QueuedAction): string {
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
