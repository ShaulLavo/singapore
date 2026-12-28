import { inlineReplacements } from '../src/inlineReplacements'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { commands } from 'vitest/browser'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import '../src/style.css'
import { Editor } from '../src/editor/Editor'
import { createPlugin } from '../src/createPlugin'
import { editorElement } from './editorElement'
import type { EditorInputRoute } from '../src/virtualization'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofKeyPress: (key: string) => Promise<void>
    proofKeyDown: (key: string) => Promise<void>
    proofKeyUp: (key: string) => Promise<void>
    proofType: (text: string) => Promise<void>
    proofImeComposition: (
      text: string,
      replacement?: readonly [number, number] | null,
    ) => Promise<void>
    proofInsertText: (text: string) => Promise<void>
  }
}

const frames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )

function textGate(accepts: () => boolean) {
  return createPlugin({
    name: 'test.ime-target',
    view(scope) {
      scope.textGate(accepts)
    },
  })
}

function protectDraft(editor: Editor, undo: boolean) {
  editor.edit({ from: 0, to: 0, text: 'protected' }, { selection: { anchor: 0, head: 9 } })
  if (undo) editor.dispatchCommand('undo')
}

async function typeAfterMovingHost(host: HTMLDivElement, editor: Editor, action: string) {
  const panel = document.createElement('div')
  const other = document.createElement('input')
  document.body.append(panel, other)
  try {
    editor.setText('ab')
    editor.focus()
    await commands.proofImeComposition('にほ')
    const locked = action.includes('locked')
    if (locked) editor.setEditability('readonly')
    if (action.endsWith('load')) editor.setText('new')
    if (action.endsWith('clear')) editor.clear()
    const expected = editor.materializeFullText()
    panel.append(host)
    if (locked) editor.setEditability('editable')
    other.focus()
    await commands.proofType('a')
    editor.focus()
    await commands.proofType('yz')
    expect(editor.materializeFullText()).toBe(expected + 'yz')
    other.focus()
    await commands.proofType('b')
    editor.focus()
    await commands.proofType('q')
    expect(other.value).toBe('ab')
    expect(editor.materializeFullText()).toBe(expected + 'yzq')
  } finally {
    document.body.append(host)
    panel.remove()
    other.remove()
  }
}

const silentInterruptionCases = [
  { method: 'form reset', action: 'load', expected: 'new' },
  { method: 'form reset', action: 'selection', expected: 'new' },
  { method: 'range rewrite', action: 'load', expected: 'new' },
  { method: 'value rewrite', action: 'load', expected: 'new' },
  { method: 'form reset', action: 'clear', expected: '' },
  { method: 'form reset', action: 'locked', expected: 'ab' },
  { method: 'form reset', action: 'unchanged', expected: 'ab' },
  { method: 'form reset', action: 'draft', expected: '' },
  { method: 'form reset', action: 'idle', expected: 'ab' },
] as const

async function typeAfterSilentInterruption(
  editor: Editor,
  host: HTMLDivElement,
  { method, action, expected }: (typeof silentInterruptionCases)[number],
  resume: 'typing' | 'composition',
) {
  const form = document.createElement('form')
  host.replaceWith(form)
  form.append(host)
  try {
    if (action !== 'draft') editor.setText('ab')
    editor.focus()
    const input = editor.getInputElement()
    if (!(input instanceof HTMLTextAreaElement)) throw new Error('Expected textarea input')
    if (action !== 'idle') await commands.proofImeComposition('にほ')
    if (action === 'locked') editor.setEditability('readonly')
    if (action === 'load' || action === 'selection') editor.setText('new')
    if (action === 'selection') editor.setSelection(1, 2)
    if (action === 'clear') editor.clear()
    if (method === 'form reset') form.reset()
    if (method === 'value rewrite') input.value = 'outside'
    if (method === 'range rewrite') input.setRangeText('outside')
    if (action === 'locked') editor.setEditability('editable')
    expect(document.activeElement).toBe(input)
    expect(editor.materializeFullText()).toBe(expected)
    expect(editor.getState().canUndo).toBe(false)
    if (resume === 'composition') {
      await commands.proofImeComposition('に')
      expect(editor.materializeFullText()).toBe(expected)
      await commands.proofInsertText('日本')
    } else await commands.proofType('yz')
    const inserted = resume === 'composition' ? '日本' : 'yz'
    const result = action === 'selection' ? 'n' + inserted + 'w' : expected + inserted
    expect(editor.materializeFullText()).toBe(result)
    expect(editor.dispatchCommand('undo')).toBe(true)
    if (action === 'selection' && resume === 'typing') editor.dispatchCommand('undo')
    expect(editor.materializeFullText()).toBe(expected)
    expect(editor.getState().canUndo).toBe(false)
    if (resume !== 'composition') return
    expect(editor.dispatchCommand('redo')).toBe(true)
    expect(editor.materializeFullText()).toBe(result)
    await commands.proofType('xy')
    expect(editor.materializeFullText()).toBe(action === 'selection' ? 'n日本xyw' : result + 'xy')
  } finally {
    form.replaceWith(host)
  }
}

// Each case runs on both routes: the textarea is the control the EditContext route must match.
describe.each<EditorInputRoute>(['edit-context', 'textarea'])('%s input route', (route) => {
  let host: HTMLDivElement
  let editor: Editor

  async function open(text: string, caret: number) {
    editor = new Editor(host, { defaultText: text, inputRoute: route })
    await frames()
    editor.focus()
    editor.setSelection(caret, caret)
    await frames()
  }

  beforeEach(() => {
    host = document.createElement('div')
    host.style.cssText = 'width: 600px; height: 200px; display: flex'
    document.body.append(host)
  })

  afterEach(() => {
    editor.dispose()
    host.remove()
  })

  it.each(['pristine', 'explicit', 'cleared', 'selection', 'after a peer edit'])(
    'preserves composition after reapplying the same selection (%s)',
    async (scenario) => {
      const selected = scenario === 'selection' || scenario === 'after a peer edit'
      editor = new Editor(host, { inputRoute: route })
      if (scenario === 'explicit') editor.setText('')
      if (scenario === 'cleared') {
        editor.setText('previous')
        editor.clear()
      }
      if (selected) editor.setText('a word')
      editor.focus()
      if (selected) editor.setSelection(6, 2)
      await commands.proofImeComposition('に')
      if (scenario === 'after a peer edit') {
        const peer = createEditorBufferSession(editor.getBufferSession()!.buffer)
        peer.applyEdits([{ from: 0, to: 0, text: 'new ' }])
      }
      const before = editor.materializeFullText()
      const { anchorOffset, headOffset } = editor.getSelections()[0]!
      editor.setSelection(anchorOffset, headOffset)
      await commands.proofInsertText('日本')
      expect(editor.materializeFullText()).toBe(before.slice(0, headOffset) + '日本')
      expect(editor.dispatchCommand('undo')).toBe(true)
      expect(editor.materializeFullText()).toBe(before)
    },
  )

  it('keeps an equivalent selection across a subsequent disjoint edit', async () => {
    const peer = await composeOverWord()
    editor.setSelection(7, 11)
    peer.applyEdits([{ from: 0, to: 0, text: 'new ' }])
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe('new header\n日本\ntail')
  })

  it('does not revive a moved selection when a host restores the original range', async () => {
    const peer = await composeOverWord()
    editor.setSelection(0, 3)
    editor.setSelection(7, 11)
    peer.applyEdits([{ from: 0, to: 0, text: 'new ' }])
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe('new header\nword\ntail')
  })

  it('keeps a fresh editor pristine until the first IME commit', async () => {
    editor = new Editor(host, { inputRoute: route })
    editor.focus()
    await commands.proofImeComposition('に')
    await commands.proofImeComposition('')
    expect(editor.getPresentationState()).toBe('empty')
    expect(editor.getState().canUndo).toBe(false)
    await commands.proofImeComposition('にほ')
    const afterComposition: string[] = []
    editor.runWhenCompositionEnds(() => afterComposition.push(editor.materializeFullText()))
    expect(editor.materializeFullText()).toBe('')
    expect(afterComposition).toEqual([])
    await commands.proofInsertText('日本')
    expect(afterComposition).toEqual(['日本'])
    expect(editor.materializeFullText()).toBe('日本')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('')
    expect(editor.getState().canUndo).toBe(false)
  })

  it('drops preedit and pending host updates when clear releases the draft', async () => {
    editor = new Editor(host, { inputRoute: route })
    editor.focus()
    await commands.proofImeComposition('語')
    editor.runWhenCompositionEnds(() => editor.setText('obsolete'))
    editor.clear()
    expect(host.querySelector('.editor-virtualized-composition')).toBeNull()
    await commands.proofImeComposition('')
    expect(editor.getPresentationState()).toBe('empty')
    await commands.proofType('a')
    expect(editor.materializeFullText()).toBe('a')
  })

  it('keeps every candidate out of a document opened by a composition gate', async () => {
    let checks = 0
    const gate = textGate(() => {
      if (++checks === 1) editor.setText('new')
      return true
    })
    editor = new Editor(host, { inputRoute: route, plugins: [gate] })
    editor.focus()
    await commands.proofImeComposition('に')
    await commands.proofImeComposition('にほ')
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe('new')
    expect(editor.getState().canUndo).toBe(false)
    expect(host.querySelector('.editor-virtualized-composition')).toBeNull()
    await commands.proofType('x')
    expect(editor.materializeFullText()).toBe('newx')
  })

  it.each(['edit', 'edit then undo', 'deny'])(
    'cancels a native commit if the gate intervenes mid-composition with %s',
    async (action) => {
      let armed = false
      const gate = textGate(() => {
        if (!armed) return true
        armed = false
        if (action === 'deny') return false
        protectDraft(editor, action === 'edit then undo')
        return true
      })
      editor = new Editor(host, { inputRoute: route, plugins: [gate] })
      editor.focus()
      await commands.proofImeComposition('に')
      armed = true
      await commands.proofInsertText('日本')
      expect(armed).toBe(false)
      expect(editor.materializeFullText()).toBe(action === 'edit' ? 'protected' : '')
      expect(editor.getState().canRedo).toBe(action === 'edit then undo')
      expect(host.querySelector('.editor-virtualized-composition')).toBeNull()
      expect(editor.getState().canUndo).toBe(action === 'edit')
      await commands.proofType('x')
      expect(editor.materializeFullText()).toBe('x')
    },
  )

  it.each(['edit', 'edit then undo'])(
    'ignores a stale native candidate after a host %s',
    async (action) => {
      editor = new Editor(host, { inputRoute: route })
      editor.focus()
      await commands.proofImeComposition('に')
      protectDraft(editor, action === 'edit then undo')
      await commands.proofInsertText('日本')
      expect(editor.materializeFullText()).toBe(action === 'edit' ? 'protected' : '')
      expect(editor.getState().canRedo).toBe(action === 'edit then undo')
      await commands.proofType('x')
      expect(editor.materializeFullText()).toBe('x')
    },
  )

  it('keeps a native replacement anchored when another view edits earlier lines', async () => {
    const buffer = createEditorTextBuffer('header\na word')
    const peer = createEditorBufferSession(buffer)
    editor = new Editor(host, { inputRoute: route })
    editor.attachSession(createEditorBufferSession(buffer))
    editor.focus()
    editor.setSelection(9, 13)
    await commands.proofImeComposition('に')
    peer.setSelection(0)
    peer.applyText('new\n')
    await commands.proofImeComposition('にほ')
    peer.applyText('line\n')
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe('new\nline\nheader\na 日本')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('new\nline\nheader\na word')
  })

  it('does not redirect the first candidate when a host creates the document during composition', async () => {
    editor = new Editor(host, { inputRoute: route })
    editor.focus()
    await commands.proofImeComposition('に')
    editor.edit({ from: 0, to: 0, text: 'host' })
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe('host')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('')
  })

  async function composeOverWord() {
    const buffer = createEditorTextBuffer('header\nword\ntail')
    const peer = createEditorBufferSession(buffer)
    editor = new Editor(host, { inputRoute: route })
    editor.attachSession(createEditorBufferSession(buffer))
    editor.focus()
    editor.setSelection(7, 11)
    await commands.proofImeComposition('に')
    return peer
  }

  it.each([
    { from: 0, to: 7, expected: '日本\ntail' },
    { from: 11, to: 16, expected: 'header\n日本' },
  ])('preserves a replacement next to a peer deletion at $from', async ({ from, to, expected }) => {
    const peer = await composeOverWord()
    peer.applyEdits([{ from, to, text: '' }])
    const before = editor.materializeFullText()
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe(expected)
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe(before)
  })

  it.each([7, 11])('preserves peer text absorbed at selection boundary %i', async (offset) => {
    const peer = await composeOverWord()
    peer.applyEdits([{ from: offset, to: offset, text: '!' }])
    const protectedText = editor.materializeFullText()
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe(protectedText)
  })

  it.each(['applyText', 'applyEdits'])(
    'keeps a peer %s at the same empty caret in its own undo step',
    async (method) => {
      const buffer = createEditorTextBuffer('')
      const peer = createEditorBufferSession(buffer)
      editor = new Editor(host, { inputRoute: route })
      editor.attachSession(createEditorBufferSession(buffer))
      editor.focus()
      await commands.proofImeComposition('に')
      if (method === 'applyText') peer.applyText('A')
      else peer.applyEdits([{ from: 0, to: 0, text: 'A' }])
      await commands.proofInsertText('日本')
      expect(editor.materializeFullText()).toBe('A日本')
      expect(editor.dispatchCommand('undo')).toBe(true)
      expect(editor.materializeFullText()).toBe('A')
    },
  )

  it.each(['before', 'inside'])(
    'validates a reentrant peer edit %s the composing range',
    async (location) => {
      const peer = await composeOverWord()
      const offset = location === 'before' ? 0 : 10
      const once = editor.onDidTransaction(() => {
        once.dispose()
        peer.applyEdits([{ from: offset, to: offset, text: 'B\n' }])
      })
      peer.applyEdits([{ from: 0, to: 0, text: 'A\n' }])
      const before = editor.materializeFullText()
      expect(before).toContain('B\n')
      await commands.proofInsertText('日本')
      const expected = location === 'before' ? 'B\nA\nheader\n日本\ntail' : before
      expect(editor.materializeFullText()).toBe(expected)
    },
  )

  it.each(['undo', 'redo'])('follows a peer %s outside the composing range', async (action) => {
    const peer = await composeOverWord()
    peer.applyEdits([{ from: 0, to: 0, text: 'new\n' }])
    peer.undo()
    if (action === 'redo') peer.redo()
    const before = editor.materializeFullText()
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe(before.replace('word', '日本'))
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe(before)
  })

  it.each(['restore', 'clear'])(
    'keeps a candidate across history %s without a text change',
    async (action) => {
      const source = createEditorTextBuffer('hello')
      createEditorBufferSession(source).applyEdits([{ from: 5, to: 5, text: '!' }])
      const saved = source.serializeHistory()!
      await open('hello!', 1)
      const { buffer } = editor.getBufferSession()!
      if (action === 'clear') expect(buffer.restoreHistory(saved)).toBe(true)
      editor.setSelection(1, 3)
      await commands.proofImeComposition('に')
      if (action === 'clear') expect(buffer.clearHistory().kind).toBe('checkout')
      if (action === 'restore') expect(buffer.restoreHistory(saved)).toBe(true)
      expect(editor.getState().canUndo).toBe(action === 'restore')
      await commands.proofInsertText('日本')
      expect(editor.materializeFullText()).toBe('h日本lo!')
      expect(editor.dispatchCommand('undo')).toBe(true)
      expect(editor.materializeFullText()).toBe('hello!')
      expect(editor.getState().canUndo).toBe(action === 'restore')
    },
  )

  it.each(['before', 'inside'])(
    'checks a history checkout %s a composing range',
    async (position) => {
      const buffer = createEditorTextBuffer('header\nword\ntail')
      const peer = createEditorBufferSession(buffer)
      const base = buffer.getHistoryGraph().currentId
      const offset = position === 'before' ? 0 : 9
      peer.applyEdits([{ from: offset, to: offset, text: 'A' }])
      editor = new Editor(host, { inputRoute: route })
      editor.attachSession(createEditorBufferSession(buffer))
      editor.focus()
      editor.setSelection(position === 'before' ? 8 : 7, 12)
      await commands.proofImeComposition('に')
      expect(buffer.checkoutHistoryState(base).kind).toBe('checkout')
      await commands.proofInsertText('日本')
      expect(editor.materializeFullText()).toBe(
        position === 'before' ? 'header\n日本\ntail' : 'header\nword\ntail',
      )
    },
  )

  it.each([
    { name: 'unchanged text', prefix: 'A', remove: true, suffix: '' },
    { name: 'both sides edited', prefix: 'A', remove: false, suffix: 'B' },
    { name: 'repeated prefix', prefix: 'head word ', remove: false, suffix: '' },
  ])(
    'follows a history checkout with $name at the original word',
    async ({ prefix, remove, suffix }) => {
      const text = 'head word tail'
      const buffer = createEditorTextBuffer(text)
      const peer = createEditorBufferSession(buffer)
      const base = buffer.getHistoryGraph().currentId
      const edits = [{ from: 0, to: 0, text: prefix }]
      if (suffix) edits.push({ from: text.length, to: text.length, text: suffix })
      peer.applyEdits(edits)
      if (remove) peer.applyEdits([{ from: 0, to: prefix.length, text: '' }])
      editor = new Editor(host, { inputRoute: route })
      editor.attachSession(createEditorBufferSession(buffer))
      editor.focus()
      const offset = remove ? 5 : 5 + prefix.length
      editor.setSelection(offset, offset + 4)
      await commands.proofImeComposition('に')
      expect(buffer.checkoutHistoryState(base).kind).toBe('checkout')
      expect(editor.getSelections()).toMatchObject([{ anchorOffset: 5, headOffset: 9 }])
      await commands.proofInsertText('日本')
      expect(editor.materializeFullText()).toBe('head 日本 tail')
      expect(editor.dispatchCommand('undo')).toBe(true)
      expect(editor.materializeFullText()).toBe(text)
    },
  )

  it('never overwrites a different word of the same length after checkout', async () => {
    const buffer = createEditorTextBuffer('head word tail')
    const peer = createEditorBufferSession(buffer)
    const base = buffer.getHistoryGraph().currentId
    peer.applyEdits([{ from: 6, to: 8, text: 'oo' }])
    editor = new Editor(host, { inputRoute: route })
    editor.attachSession(createEditorBufferSession(buffer))
    editor.focus()
    editor.setSelection(5, 9)
    await commands.proofImeComposition('に')
    expect(buffer.checkoutHistoryState(base).kind).toBe('checkout')
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe('head word tail')
  })

  it.each(['remote', 'external', 'replay', 'local', 'view'] as const)(
    'follows a safe %s write routed through this view',
    async (origin) => {
      await composeOverWord()
      editor.edit({ from: 0, to: 0, text: 'a ' }, { origin, history: 'skip' })
      await commands.proofInsertText('日本')
      expect(editor.materializeFullText()).toBe('a header\n日本\ntail')
      expect(editor.dispatchCommand('undo')).toBe(true)
      expect(editor.materializeFullText()).toBe('a header\nword\ntail')
    },
  )

  it.each(['edit', 'undo', 'redo'])(
    'follows a safe buffer %s with no source view',
    async (action) => {
      const peer = await composeOverWord()
      const { buffer } = peer
      buffer.applyEdits(peer.getSelections(), [{ from: 0, to: 0, text: 'a ' }])
      if (action !== 'edit') buffer.undo()
      if (action === 'redo') buffer.redo()
      const before = editor.materializeFullText()
      await commands.proofInsertText('日本')
      expect(editor.materializeFullText()).toBe(before.replace('word', '日本'))
      expect(editor.dispatchCommand('undo')).toBe(true)
      expect(editor.materializeFullText()).toBe(before)
    },
  )

  it.each(['before', 'inside', 'correction'])(
    'checks a peer change at compositionstart %s the replacement',
    async (location) => {
      const buffer = createEditorTextBuffer('head word')
      const peer = createEditorBufferSession(buffer)
      editor = new Editor(host, { inputRoute: route })
      editor.attachSession(createEditorBufferSession(buffer))
      editor.focus()
      const correction = location === 'correction'
      editor.setSelection(correction ? 9 : 5, 9)
      const input = route === 'edit-context' ? editContextInput(editor) : editorElement(editor)
      const offset = location === 'before' ? 0 : 6
      input.addEventListener(
        'compositionstart',
        () => {
          peer.applyEdits([{ from: offset, to: offset, text: 'a ' }])
        },
        { once: true },
      )
      await commands.proofImeComposition('に', correction ? [5, 9] : null)
      await commands.proofInsertText('日本')
      const expected = location === 'before' ? 'a head 日本' : 'head wa ord'
      expect(editor.materializeFullText()).toBe(expected)
    },
  )

  it('never overwrites an edit inside the range being composed', async () => {
    const buffer = createEditorTextBuffer('a word')
    const peer = createEditorBufferSession(buffer)
    editor = new Editor(host, { inputRoute: route })
    editor.attachSession(createEditorBufferSession(buffer))
    editor.focus()
    editor.setSelection(2, 6)
    await commands.proofImeComposition('に')
    peer.setSelection(4)
    peer.applyText('!')
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe('a wo!rd')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('a word')
  })

  it('cannot rearm a cancelled candidate through a later peer edit', async () => {
    const buffer = createEditorTextBuffer('a word')
    const peer = createEditorBufferSession(buffer)
    editor = new Editor(host, { inputRoute: route })
    editor.attachSession(createEditorBufferSession(buffer))
    editor.focus()
    editor.setSelection(2, 6)
    await commands.proofImeComposition('に')
    editor.setSelection(0, 1)
    peer.applyText('!')
    await commands.proofInsertText('日本')
    expect(editor.materializeFullText()).toBe('a word!')
    expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 1 }])
  })

  it('protects the text behind the caret when a peer edits inside a native correction', async () => {
    const buffer = createEditorTextBuffer('hello world')
    const peer = createEditorBufferSession(buffer)
    editor = new Editor(host, { inputRoute: route })
    editor.attachSession(createEditorBufferSession(buffer))
    editor.focus()
    editor.setSelection(5)
    await commands.proofImeComposition('Hello', [0, 5])
    peer.setSelection(1)
    peer.applyText('!')
    await commands.proofInsertText('Hello')
    expect(editor.materializeFullText()).toBe('h!ello world')
  })

  it.each(['clear', 'replace'])('isolates continued native candidates after %s', async (action) => {
    editor = new Editor(host, { inputRoute: route })
    editor.focus()
    await commands.proofImeComposition('に')
    if (action === 'clear') editor.clear()
    else editor.setText('new')
    await commands.proofImeComposition('にほ')
    await commands.proofInsertText('日本')
    const next = action === 'clear' ? '' : 'new'
    expect(editor.materializeFullText()).toBe(next)
    expect(editor.getState().canUndo).toBe(false)
    await commands.proofType('x')
    expect(editor.materializeFullText()).toBe(next + 'x')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe(next)
  })

  it('drops the native candidate and caret when a preview takes over a fresh view', async () => {
    editor = new Editor(host, { inputRoute: route })
    editor.focus()
    await commands.proofImeComposition('語')
    expect(host.querySelector('.editor-virtualized-composition')?.textContent).toBe('語')
    editor.setContent('preview')
    expect(host.querySelector('.editor-virtualized-composition')).toBeNull()
    expect(host.querySelector('.editor-virtualized-caret:not([hidden])')).toBeNull()
    await commands.proofImeComposition('')
    expect(editor.materializeFullText()).toBe('preview')
    editor.clear()
    editor.focus()
    await commands.proofInsertText('x')
    expect(editor.materializeFullText()).toBe('x')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('')
  })

  it('keeps a canceled candidate out of text and undo during a read-only toggle', async () => {
    await open('ab', 2)
    const changes: string[] = []
    editor.onDidTransaction(() => changes.push(editor.materializeFullText()))
    const context = route === 'edit-context' ? editContextInput(editor) : editor.getInputElement()
    let ended = false
    context.addEventListener(
      'compositionend',
      () => {
        ended = true
      },
      { once: true },
    )
    await commands.proofImeComposition('にほ')
    editor.setEditability('readonly')
    editor.setEditability('editable')
    expect(ended).toBe(route === 'edit-context')
    expect(changes).toEqual([])
    await commands.proofKeyPress('Backspace')
    // Detaching EditContext already ended composition. Backspace is a real
    // document edit there. The focused textarea is still editing its candidate.
    if (route === 'edit-context') {
      expect(editor.materializeFullText()).toBe('a')
      expect(changes).toEqual(['a'])
      expect(editor.dispatchCommand('undo')).toBe(true)
      expect(editor.materializeFullText()).toBe('ab')
      return
    }
    expect(editor.materializeFullText()).toBe('ab')
    expect(editor.getState().canUndo).toBe(false)
    expect(changes).toEqual([])
    await commands.proofImeComposition('')
    expect(editor.materializeFullText()).toBe('ab')
    expect(editor.getState().canUndo).toBe(false)
    await commands.proofType('x')
    expect(editor.materializeFullText()).toBe('abx')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('ab')
    expect(editor.getState().canUndo).toBe(false)
    expect(changes).toEqual(['abx', 'ab'])
  })

  if (route === 'textarea') {
    it.each(['current', 'replaced'])(
      'keeps native Backspace with the IME while its document is %s',
      async (action) => {
        await open('ab', 2)
        await commands.proofImeComposition('にほ')
        if (action === 'replaced') editor.setText('new')
        expect(editor.materializeFullText()).toBe(action === 'replaced' ? 'new' : 'ab')
        await commands.proofKeyPress('Backspace')
        expect(editor.materializeFullText()).toBe(action === 'replaced' ? 'new' : 'ab')
        expect(editor.getState().canUndo).toBe(false)
        await commands.proofInsertText('日本')
        expect(editor.materializeFullText()).toBe(action === 'replaced' ? 'new' : 'ab日本')
        expect(editor.getState().canUndo).toBe(action === 'current')
      },
    )

    it.each(silentInterruptionCases)(
      'resumes focused typing after silent $method during composition ($action)',
      async (scenario) => {
        editor = new Editor(host, { inputRoute: route })
        await typeAfterSilentInterruption(editor, host, scenario, 'typing')
      },
    )

    it.each(silentInterruptionCases)(
      'starts a fresh composition after silent $method ($action)',
      async (scenario) => {
        editor = new Editor(host, { inputRoute: route })
        await typeAfterSilentInterruption(editor, host, scenario, 'composition')
      },
    )

    it.each(['load', 'locked load', 'clear', 'locked clear', 'locked', 'unchanged'])(
      'resumes native typing after the composing host changes panels (%s)',
      async (action) => {
        editor = new Editor(host, { inputRoute: route })
        await typeAfterMovingHost(host, editor, action)
      },
    )

    it.each(['load', 'locked load', 'clear'])(
      'resumes typing when rewriting the textarea silently ends a canceled composition (%s)',
      async (action) => {
        await open('ab', 2)
        await commands.proofImeComposition('にほ')
        if (action === 'locked load') editor.setEditability('readonly')
        if (action === 'clear') editor.clear()
        else editor.setText('new')
        if (action === 'locked load') editor.setEditability('editable')
        const input = editor.getInputElement()
        if (!(input instanceof HTMLTextAreaElement)) throw new Error('Expected textarea input')
        input.setRangeText('x', input.selectionStart, input.selectionEnd, 'end')
        input.dispatchEvent(
          new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }),
        )
        const expected = action === 'clear' ? '' : 'new'
        expect(editor.materializeFullText()).toBe(expected)
        await commands.proofInsertText('日本')
        expect(editor.materializeFullText()).toBe(expected)
        expect(editor.getState().canUndo).toBe(false)
        await commands.proofType('zy')
        expect(editor.materializeFullText()).toBe(expected + 'zy')
        expect(editor.dispatchCommand('undo')).toBe(true)
        expect(editor.materializeFullText()).toBe(expected)
        expect(editor.getState().canUndo).toBe(false)
      },
    )

    it.each([
      ['key', 'axbc', 'axzbc'],
      ['direct', 'axbc', 'axzbc'],
      ['late commit', 'abc', 'azbc'],
      ['replaced', 'new', 'newz'],
    ] as const)(
      'resumes textarea input without copying preedit after a read-only toggle (%s)',
      async (action, expected, typed) => {
        await open('abc', 1)
        await commands.proofImeComposition('に')
        editor.setEditability('readonly')
        if (action === 'replaced') editor.setText('new')
        editor.setEditability('editable')
        if (action === 'key') await commands.proofKeyPress('x')
        if (action === 'direct') document.execCommand('insertText', false, 'x')
        const commit = action === 'late commit' || action === 'replaced'
        if (commit) await commands.proofInsertText('日本')
        expect(editor.materializeFullText()).toBe(expected)
        expect(editor.getState().canUndo).toBe(!commit)
        await commands.proofType('z')
        expect(editor.materializeFullText()).toBe(typed)
      },
    )
  }

  it('mounts the element the route names', async () => {
    await open('hello world', 5)
    const input = editor.getInputElement()
    expect(input.tagName).toBe(route === 'edit-context' ? 'DIV' : 'TEXTAREA')
    expect(document.activeElement).toBe(input)
  })

  it('types, deletes and breaks lines', async () => {
    await open('hello world', 5)
    await commands.proofType('ab')
    await commands.proofKeyPress('Backspace')
    await commands.proofKeyPress('Enter')
    await frames()
    expect(editor.materializeFullText()).toBe('helloa\n world')
  })

  it('commits a composition once, as its final candidate', async () => {
    await open('hello world', 5)
    await commands.proofImeComposition('に')
    await commands.proofImeComposition('にほ')
    await frames()
    expect(editor.materializeFullText()).toBe('hello world')
    await commands.proofInsertText('日本')
    await frames()
    expect(editor.materializeFullText()).toBe('hello日本 world')
    await commands.proofType('x')
    await frames()
    expect(editor.materializeFullText()).toBe('hello日本x world')
  })

  it('keeps a committed composition styled at a hidden closing delimiter', async () => {
    await open('**bold**', 6)
    editor.add(
      inlineReplacements(() => [
        { id: 'open', startIndex: 0, endIndex: 2, text: '', reveal: 'never' },
        {
          id: 'style',
          startIndex: 2,
          endIndex: 6,
          text: '',
          className: 'test-ime-bold',
          passthrough: true,
          reveal: 'never',
        },
        { id: 'close', startIndex: 6, endIndex: 8, text: '', reveal: 'never' },
      ]),
    )
    await commands.proofImeComposition('に')
    await commands.proofImeComposition('にほ')
    await frames()
    expect(editor.materializeFullText()).toBe('**bold**')
    await commands.proofInsertText('日本')
    await expect
      .poll(() => host.querySelector('.test-ime-bold[data-editor-inline-run]')?.textContent)
      .toBe('bold日本')
    expect(editor.materializeFullText()).toBe('**bold日本**')
  })

  it('leaves the document alone when a composition is abandoned', async () => {
    await open('hello world', 5)
    await commands.proofImeComposition('か')
    await commands.proofImeComposition('')
    await frames()
    expect(editor.materializeFullText()).toBe('hello world')
  })

  it('replaces the word a correction reaches back over', async () => {
    await open('hello world', 5)
    await commands.proofImeComposition('Hello', [0, 5])
    await commands.proofInsertText('Hello')
    await frames()
    expect(editor.materializeFullText()).toBe('Hello world')
  })

  it('draws the candidate of a composition started over a selection', async () => {
    await open('hello world', 0)
    editor.setSelection(0, 5)
    await frames()
    await commands.proofImeComposition('k')
    await frames()
    const preedit = host.querySelector('.editor-virtualized-composition')?.textContent
    await commands.proofInsertText('K')
    await frames()
    expect({ preedit, text: editor.materializeFullText() }).toEqual({
      preedit: 'k',
      text: 'K world',
    })
  })

  it('keeps the selection and the input in step when a composition over it is abandoned', async () => {
    await open('hello world', 0)
    editor.setSelection(0, 5)
    await frames()
    await commands.proofImeComposition('か')
    await commands.proofImeComposition('')
    await frames()
    const abandoned = editor.materializeFullText()
    await commands.proofType('x')
    await frames()
    expect({ abandoned, typed: editor.materializeFullText() }).toEqual({
      abandoned: 'hello world',
      typed: 'x world',
    })
  })

  it('closes a typed bracket but not a composed one', async () => {
    // Auto-close fires before whitespace, as in VS Code.
    await open('a b', 1)
    await commands.proofType('(')
    await frames()
    const typed = editor.materializeFullText()
    await commands.proofKeyPress('Delete')
    await commands.proofKeyPress('Backspace')
    await commands.proofImeComposition('(')
    await commands.proofInsertText('(')
    await frames()
    expect({ typed, composed: editor.materializeFullText() }).toEqual({
      typed: 'a() b',
      composed: 'a( b',
    })
  })

  it('inserts text that arrives with no key behind it', async () => {
    await open('hello world', 5)
    await commands.proofInsertText(' there')
    await frames()
    expect(editor.materializeFullText()).toBe('hello there world')
  })
})

function editContextInput(editor: Editor): EventTarget {
  const input = editor.getInputElement() as HTMLElement & { editContext: EventTarget | null }
  if (!input.editContext) throw new Error('Expected an attached EditContext')
  return input.editContext
}

function textUpdate(context: EventTarget, text: string): void {
  context.dispatchEvent(
    Object.assign(new Event('textupdate'), {
      text,
      updateRangeStart: 0,
      updateRangeEnd: 0,
      selectionStart: text.length,
      selectionEnd: text.length,
    }),
  )
}

it.each(['before clear', 'after clear'])(
  'resumes EditContext when the discarded composition ends %s',
  (when) => {
    const host = document.createElement('div')
    host.style.cssText = 'width: 600px; height: 200px; display: flex'
    document.body.append(host)
    const editor = new Editor(host, { inputRoute: 'edit-context' })
    try {
      editor.focus()
      const original = editContextInput(editor)
      original.dispatchEvent(new CompositionEvent('compositionstart'))
      editor.detachSession()
      const end = new CompositionEvent('compositionend', { data: '古' })
      if (when === 'before clear') original.dispatchEvent(end)
      editor.clear()
      if (when === 'after clear') {
        textUpdate(original, '古')
        original.dispatchEvent(end)
      }
      expect(editor.getPresentationState()).toBe('empty')
      textUpdate(editContextInput(editor), 'x')
      expect(editor.materializeFullText()).toBe('x')
      expect(editor.dispatchCommand('undo')).toBe(true)
      expect(editor.materializeFullText()).toBe('')
    } finally {
      editor.dispose()
      host.remove()
    }
  },
)

describe('what a screen reader reads on the EditContext route', () => {
  let host: HTMLDivElement
  let editor: Editor

  beforeEach(async () => {
    host = document.createElement('div')
    host.style.cssText = 'width: 600px; height: 200px; display: flex'
    document.body.append(host)
    editor = new Editor(host, {
      defaultText: 'first line\nsecond line',
      inputRoute: 'edit-context',
    })
    await frames()
    editor.focus()
  })

  afterEach(() => {
    editor.dispose()
    host.remove()
  })

  function readerView() {
    const input = editor.getInputElement()
    const selection = document.getSelection()!
    return {
      text: input.textContent,
      inside: selection.anchorNode === input.firstChild && selection.focusNode === input.firstChild,
      anchor: selection.anchorOffset,
      focus: selection.focusOffset,
    }
  }

  it('holds the lines around the caret and the caret inside them', async () => {
    editor.setSelection(13, 13)
    await frames()
    expect(readerView()).toEqual({
      text: 'first line\nsecond line',
      inside: true,
      anchor: 13,
      focus: 13,
    })
  })

  it('keeps a backward selection backward', async () => {
    editor.setSelection(9, 2)
    await frames()
    expect(readerView()).toMatchObject({ inside: true, anchor: 9, focus: 2 })
  })

  it('follows the text as it is typed', async () => {
    editor.setSelection(5, 5)
    await frames()
    await commands.proofType('!')
    await frames()
    expect(readerView()).toEqual({
      text: 'first! line\nsecond line',
      inside: true,
      anchor: 6,
      focus: 6,
    })
  })

  it('leaves mouse and keyboard selection to the editor', async () => {
    const row = host.querySelector<HTMLElement>('.editor-virtualized-row')!
    const text = Array.from(row.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 1)
    const start = range.getBoundingClientRect()
    range.setStart(text, 5)
    range.setEnd(text, 6)
    const end = range.getBoundingClientRect()
    const y = start.top + start.height / 2
    row.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        clientX: start.left + 1,
        clientY: y,
        detail: 1,
      }),
    )
    document.dispatchEvent(
      new MouseEvent('mousemove', { bubbles: true, clientX: end.left + 1, clientY: y, buttons: 1 }),
    )
    document.dispatchEvent(
      new MouseEvent('mouseup', { bubbles: true, clientX: end.left + 1, clientY: y }),
    )
    await frames()
    // The window starts at the document's start here, so its offsets are the editor's.
    expect(readerView()).toMatchObject({ inside: true, anchor: 0, focus: 5 })

    await commands.proofKeyDown('Shift')
    await commands.proofKeyPress('ArrowRight')
    await commands.proofKeyUp('Shift')
    await frames()
    expect(readerView()).toMatchObject({ inside: true, anchor: 0, focus: 6 })
  })
})
