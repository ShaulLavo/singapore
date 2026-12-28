import {
  applyBatchToPieceTable,
  createEditorBufferSession,
  createEditorTextBuffer,
} from '@singapore-editor/core'
import { createPlugin, EDITOR_PASTE_HANDLER, type EditorPasteHandler } from '@singapore-editor/dom'
import { Editor, type EditorPlugin } from '@singapore-editor/singapore'
import { composer } from '@singapore-editor/singapore/composer'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:480px;height:200px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  host.remove()
})

test('a bare editor accepts and undoes the first keystroke without a load', async () => {
  editor = new Editor(host)
  const edits: string[] = []
  editor.onDidTransaction(({ edits: batch }) => edits.push(batch[0]!.text))
  editor.focus()
  expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 0 }])
  expect(editor.getPresentationState()).toBe('empty')
  await expect
    .poll(() => host.querySelector('.editor-virtualized-caret:not([hidden])'))
    .toBeTruthy()
  await userEvent.keyboard('a')
  expect(editor.materializeFullText()).toBe('a')
  expect(edits).toEqual(['a'])
  expect(editor.getPresentationState()).toBe('live')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
  expect(editor.getPresentationState()).toBe('live')
  expect(editor.dispatchCommand('redo')).toBe(true)
  expect(editor.materializeFullText()).toBe('a')
})

test('an unloaded range cannot move the pristine caret or carry over to later typing', async () => {
  editor = new Editor(host)
  editor.setSelection(1, 3)
  expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 0 }])
  expect(editor.getPresentationState()).toBe('empty')
  editor.focus()
  await userEvent.keyboard('a')
  expect(editor.materializeFullText()).toBe('a')
  expect(editor.getSelections()).toMatchObject([{ anchorOffset: 1, headOffset: 1 }])
})

function authorPlugin(author: typeof applyBatchToPieceTable) {
  return createPlugin({
    name: 'test.author',
    view(scope) {
      scope.authorEdits(author)
    },
  })
}

test.each(['no sync', 'empty sync', 'first value'])(
  'an authored editor paints the first caret and IME candidate after %s',
  (scenario) => {
    const outside = document.createElement('p')
    outside.textContent = 'outside'
    document.body.append(outside)
    const selection = document.getSelection()!
    const author = vi.fn(applyBatchToPieceTable)
    try {
      selection.selectAllChildren(outside)
      editor = new Editor(host, { inputRoute: 'textarea', plugins: [authorPlugin(author)] })
      if (scenario === 'empty sync') editor.syncText('')
      if (scenario === 'first value') editor.syncText('first')
      expect(selection.toString()).toBe('outside')
    } finally {
      selection.removeAllRanges()
      outside.remove()
    }
    editor.focus()
    const input = editor.getInputElement()
    expect(host.querySelector('.editor-virtualized-caret:not([hidden])')).toBeTruthy()
    const before = editor.materializeFullText()
    const offset = editor.getSelections()[0]!.headOffset
    if (scenario === 'first value') expectCaretAtTextEnd(offset)
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'に' }))
    expect(host.querySelector('.editor-virtualized-composition')?.textContent).toBe('に')
    expect(editor.materializeFullText()).toBe(before)
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
    expect(host.querySelector('.editor-virtualized-composition')).toBeNull()
    expect(editor.materializeFullText()).toBe(
      before.slice(0, offset) + '日本' + before.slice(offset),
    )
    expect(author.mock.calls.at(-1)?.[1]).toEqual([{ from: offset, to: offset, text: '日本' }])
  },
)

function expectCaretAtTextEnd(offset: number) {
  const row = host.querySelector('[data-editor-virtual-row="0"]')!
  const text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT).nextNode()!
  const range = document.createRange()
  range.setStart(text, 0)
  range.setEnd(text, offset)
  const caret = host.querySelector('.editor-virtualized-caret:not([hidden])')!
  expect(
    Math.abs(caret.getBoundingClientRect().left - range.getBoundingClientRect().right),
  ).toBeLessThan(2)
}

test.each(['syncText', 'setContent'])(
  'an explicit edit author keeps the first key after %s',
  async (method) => {
    const author = vi.fn(applyBatchToPieceTable)
    editor = new Editor(host, { plugins: [authorPlugin(author)] })
    const session = editor.getBufferSession()
    if (method === 'syncText') editor.syncText('')
    if (method === 'setContent') editor.setContent('draft')
    editor.focus()
    expect(host.querySelector('.editor-virtualized-caret:not([hidden])')).toBeTruthy()
    await userEvent.keyboard('x')
    expect(editor.materializeFullText()).toBe(method === 'syncText' ? 'x' : 'draftx')
    expect(author.mock.calls.map(([, edits]) => edits[0]!.text)).toEqual(
      method === 'syncText' ? ['x'] : ['draft', 'x'],
    )
    expect(editor.getBufferSession()).toBe(session)
  },
)

test('a composer accepts a multiline draft and submits it once without a load', async () => {
  const drafts: string[] = []
  editor = new Editor(host, {
    kit: composer({
      placeholder: 'Write a reply',
      onSubmit: (_, context) => drafts.push(context.editor.materializeFullText()),
    }),
  })
  editor.focus()
  const placeholder = host.querySelector<HTMLElement>('.editor-composer-placeholder')!
  expect(placeholder.hidden).toBe(false)
  await userEvent.keyboard('a{Shift>}{Enter}{/Shift}b{Enter}')
  expect(drafts).toEqual(['a\nb'])
  expect(editor.materializeFullText()).toBe('a\nb')
  expect(placeholder.hidden).toBe(true)
})

test.each(['defaultText', 'setText'])(
  'explicit empty %s starts live and editable',
  async (load) => {
    editor = load === 'defaultText' ? new Editor(host, { defaultText: '' }) : new Editor(host)
    if (load === 'setText') editor.setText('')
    expect(editor.getPresentationState()).toBe('live')
    editor.focus()
    await userEvent.keyboard('a')
    expect(editor.materializeFullText()).toBe('a')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe('')
  },
)

const emptyEditors = ['editor', 'composer'] as const

function focusEmpty(kind: (typeof emptyEditors)[number]): HTMLElement {
  editor = kind === 'composer' ? new Editor(host, { kit: composer() }) : new Editor(host)
  editor.focus()
  return editor.getInputElement()
}

function paste(input: HTMLElement): void {
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', 'first paste')
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  input.dispatchEvent(event)
}

test.each(emptyEditors)('a fresh %s can paste and undo', (kind) => {
  paste(focusEmpty(kind))
  expect(editor.materializeFullText()).toBe('first paste')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
})

function drop(input: HTMLElement): void {
  const dataTransfer = new DataTransfer()
  dataTransfer.setData('text/plain', 'first drop')
  const { left, top } = host.getBoundingClientRect()
  const event = new MouseEvent('drop', {
    bubbles: true,
    cancelable: true,
    clientX: left + 6,
    clientY: top + 8,
  })
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  input.dispatchEvent(event)
}

test.each(emptyEditors)('a fresh %s accepts dropped text and gives it one undo entry', (kind) => {
  drop(focusEmpty(kind))
  expect(editor.materializeFullText()).toBe('first drop')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.getState().canUndo).toBe(false)
  expect(editor.materializeFullText()).toBe('')
})

test.each(['paste', 'drop'])('an interrupted first %s leaves a preview intact', (source) => {
  const asked: string[] = []
  const handler: EditorPasteHandler = {
    mimeTypes: ['text/plain'],
    handlePaste(context) {
      asked.push(context.source)
      editor.setContent('preview')
      return null
    },
  }
  editor = new Editor(host, {
    plugins: [
      {
        activate: (context) =>
          context.registerCapabilityContribution({
            createContribution: (registry) =>
              registry.registerProvider(EDITOR_PASTE_HANDLER, { language: '*' }, handler),
          }),
      },
    ],
  })
  const edits: string[] = []
  editor.onDidTransaction((event) => edits.push(event.edits[0]!.text))
  editor.focus()
  const transfer = source === 'drop' ? drop : paste
  transfer(editor.getInputElement())
  expect(asked).toEqual([source])
  expect(editor.materializeFullText()).toBe('preview')
  expect(edits).toEqual([])
})

test.each(emptyEditors)('a fresh %s commits only the final IME candidate', (kind) => {
  const input = focusEmpty(kind)
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'に' }))
  expect(editor.getPresentationState()).toBe('empty')
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
  expect(editor.materializeFullText()).toBe('日本')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
})

test('clear discards a pending IME candidate from the previous draft', async () => {
  const input = focusEmpty('composer')
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'に' }))
  editor.clear()
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
  expect(editor.getPresentationState()).toBe('empty')
  await userEvent.keyboard('a')
  expect(editor.materializeFullText()).toBe('a')
})

test.each(['clear', 'replace'])('a late IME commit cannot cross %s', (action) => {
  const input = focusEmpty('editor')
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'に' }))
  if (action === 'clear') editor.clear()
  else editor.setText('replacement')
  const commit = new InputEvent('beforeinput', {
    inputType: 'insertFromComposition',
    data: '日本',
    bubbles: true,
    cancelable: true,
  })
  input.dispatchEvent(commit)
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
  const expected = action === 'clear' ? '' : 'replacement'
  expect(editor.materializeFullText()).toBe(expected)
  expect(editor.getState().canUndo).toBe(false)
  if (commit.inputType === 'insertFromComposition') expect(commit.defaultPrevented).toBe(true)
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '語' }))
  expect(editor.materializeFullText()).toBe(expected + '語')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe(expected)
})

test.each(['read-only', 'preview', 'replacement'])(
  'a text gate cannot send first input into %s',
  (destination) => {
    let armed = false
    const gate = createPlugin({
      name: 'test.gate',
      view(scope) {
        scope.textGate(() => {
          if (!armed) return true
          armed = false
          if (destination === 'read-only') scope.requireReadOnly()
          if (destination === 'preview') editor.setContent('preview')
          if (destination === 'replacement') editor.setText('replacement')
          return true
        })
      },
    })
    editor = new Editor(host, { plugins: [gate] })
    editor.focus()
    armed = true
    const event = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertText',
      data: 'x',
    })
    editor.getInputElement().dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(armed).toBe(false)
    expect(editor.materializeFullText()).toBe(destination === 'read-only' ? '' : destination)
    expect(editor.getState().canUndo).toBe(false)
  },
)

test('a compositionend without another input event cannot overwrite a new selection', async () => {
  editor = new Editor(host, { defaultText: 'keep', inputRoute: 'textarea' })
  editor.focus()
  const input = editor.getInputElement()
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  editor.setSelection(0, 4)
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '語' }))
  expect(editor.materializeFullText()).toBe('keep')
  expect(editor.getState().canUndo).toBe(false)
  expect(editor.getSelections()).toMatchObject([{ anchorOffset: 0, headOffset: 4 }])
  await userEvent.keyboard('x')
  expect(editor.materializeFullText()).toBe('x')
})

function supplyNativeEdit(input: HTMLTextAreaElement, text: string) {
  input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end')
  input.dispatchEvent(
    new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }),
  )
}

test('a rejected native textarea edit cannot leak into the next allowed input', () => {
  let allowed = false
  const gate = createPlugin({
    name: 'test.reject-native',
    view: (scope) => scope.textGate(() => allowed),
  })
  editor = new Editor(host, { inputRoute: 'textarea', plugins: [gate] })
  editor.focus()
  const input = editor.getInputElement() as HTMLTextAreaElement
  supplyNativeEdit(input, 'x')
  expect(editor.materializeFullText()).toBe('')
  expect(editor.getPresentationState()).toBe('empty')
  allowed = true
  supplyNativeEdit(input, 'y')
  expect(editor.materializeFullText()).toBe('y')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
})

function switchOnFirstText() {
  let checks = 0
  const gate = createPlugin({
    name: 'test.switch-once',
    view(scope) {
      scope.textGate(() => {
        if (++checks === 1) editor.setText('new')
        return true
      })
    },
  })
  editor = new Editor(host, { plugins: [gate] })
  editor.focus()
  return () => checks
}

test.each(['Backspace', 'Enter', 'ArrowLeft'])(
  'a cancelled composition still owns an unflagged %s until it ends',
  async (key) => {
    const checks = switchOnFirstText()
    const input = editor.getInputElement()
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(editor.materializeFullText()).toBe('new')
    const before = editor.getSelections()
    const command = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    input.dispatchEvent(command)
    expect(command.defaultPrevented).toBe(false)
    expect(editor.materializeFullText()).toBe('new')
    expect(editor.getState().canUndo).toBe(false)
    expect(editor.getSelections()).toEqual(before)
    expect(checks()).toBe(1)
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '語' }))
    await userEvent.keyboard('{Backspace}')
    expect(editor.materializeFullText()).toBe('ne')
  },
)

test.each(['insertLineBreak', 'insertText', 'deleteContentBackward'])(
  'does not retry a discarded candidate through an unflagged %s beforeinput',
  (inputType) => {
    const checks = switchOnFirstText()
    const input = editor.getInputElement()
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    const edit = new InputEvent('beforeinput', {
      inputType,
      data: inputType === 'insertText' ? '語' : null,
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(edit)
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '語' }))
    expect(editor.materializeFullText()).toBe('new')
    expect(editor.getState().canUndo).toBe(false)
    expect(edit.defaultPrevented).toBe(true)
    expect(checks()).toBe(1)
  },
)

test.each(['draft', 'loaded'])(
  'keeps unflagged textarea input with the canceled IME after a read-only toggle (%s)',
  async (kind) => {
    editor = new Editor(host, { inputRoute: 'textarea' })
    if (kind === 'loaded') editor.setText('ab')
    const text = editor.materializeFullText()
    editor.focus()
    const input = editor.getInputElement()
    if (!(input instanceof HTMLTextAreaElement)) throw new Error('Expected textarea input')
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input.value = text + 'にほ'
    input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'にほ' }))
    editor.setEditability('readonly')
    editor.setEditability('editable')
    const deletion = new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(deletion)
    expect(deletion.defaultPrevented).toBe(true)
    input.value = text + 'に'
    input.dispatchEvent(
      new InputEvent('input', { inputType: 'deleteContentBackward', bubbles: true }),
    )
    expect(editor.materializeFullText()).toBe(text)
    expect(editor.getState().canUndo).toBe(false)
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
    expect(input.value).toBe(text)
    await userEvent.keyboard('x')
    expect(editor.materializeFullText()).toBe(text + 'x')
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe(text)
  },
)

test.each(['x', '{Enter}', '{Shift>}{Enter}{/Shift}'])(
  'a trusted %s checks the gate only on the path that will insert it',
  async (key) => {
    const checks = switchOnFirstText()
    await userEvent.keyboard(key)
    expect(editor.materializeFullText()).toBe('new')
    expect(checks()).toBe(1)
    await userEvent.keyboard('y')
    expect(editor.materializeFullText()).toBe('newy')
    expect(checks()).toBe(2)
  },
)

test.each(['cut', 'paste'] as const)(
  'the native %s event owns its text gate and consumes cancelled transfers',
  (action) => {
    const checks = switchOnFirstText()
    const input = editor.getInputElement()
    const key = action === 'cut' ? 'x' : 'v'
    const shortcut = new KeyboardEvent('keydown', {
      key,
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    const handled = editor.dispatchCommand(action, { event: shortcut })
    const beforeTransfer = checks()
    const data = new DataTransfer()
    data.setData('text/plain', 'paste')
    const transfer = new Event(action, { bubbles: true, cancelable: true })
    Object.defineProperty(transfer, 'clipboardData', { value: data })
    input.dispatchEvent(transfer)
    expect(editor.materializeFullText()).toBe('new')
    expect(handled).toBe(true)
    expect(beforeTransfer).toBe(0)
    expect(checks()).toBe(1)
    expect(transfer.defaultPrevented).toBe(true)
    expect(editor.getState().canUndo).toBe(false)
  },
)

test('dragging over an editor defers text acceptance until drop', () => {
  const checks = switchOnFirstText()
  const input = editor.getInputElement()
  const { left, top } = host.getBoundingClientRect()
  input.dispatchEvent(
    new MouseEvent('dragover', {
      bubbles: true,
      cancelable: true,
      clientX: left + 6,
      clientY: top + 8,
    }),
  )
  const beforeDrop = checks()
  drop(input)
  expect(editor.materializeFullText()).toBe('new')
  expect(beforeDrop).toBe(0)
  expect(checks()).toBe(1)
})

function observeTyping(typing: (boolean | undefined)[]): EditorPlugin {
  return {
    activate: (context) =>
      context.registerViewContribution({
        createContribution: () => ({
          update(_snapshot, kind, change) {
            if (kind === 'content' && change?.edits.length) typing.push(change.typing)
          },
          dispose() {},
        }),
      }),
  }
}

test('a selection in the first text paint cannot take the keyboard edit’s typing flag', async () => {
  const typing: (boolean | undefined)[] = []
  editor = new Editor(host, {
    plugins: [observeTyping(typing)],
    onInitialPaint(event) {
      if (event.phase === 'text') editor.setSelection(0)
    },
  })
  editor.focus()
  await userEvent.keyboard('x')
  expect(editor.materializeFullText()).toBe('x')
  expect(typing).toEqual([true])
  editor.edit({ from: 0, to: 0, text: 'later' })
  expect(typing).toEqual([true, undefined])
})

test('first paint can replace the document without republishing the obsolete edit', async () => {
  const lengths: number[] = []
  const edits: string[] = []
  let replace = true
  editor = new Editor(host, {
    onInitialPaint(event) {
      if (!replace || event.phase !== 'text') return
      replace = false
      editor.setText('replacement')
    },
    onChange: (state) => lengths.push(state.length),
  })
  editor.onDidTransaction((event) => edits.push(event.edits[0]!.text))
  editor.focus()
  await userEvent.keyboard('x')
  expect(editor.materializeFullText()).toBe('replacement')
  expect(edits).toEqual(['x', 'replacement'])
  expect(lengths).toContain(11)
  expect(lengths.slice(lengths.indexOf(11))).not.toContain(1)
})

test.each(['detach', 'clear'])('first input cannot replace a preview after %s', async (action) => {
  let first = true
  editor = new Editor(host, {
    onInitialPaint(event) {
      if (!first || event.phase !== 'text') return
      first = false
      if (action === 'detach') editor.detachSession()
      else editor.clear()
      editor.setContent('preview')
    },
  })
  editor.focus()
  await userEvent.keyboard('x')
  expect(editor.materializeFullText()).toBe('preview')
  expect(editor.getKeymapContext().writable).toBe(false)
  expect(host.textContent).toContain('preview')
})

function appendOnType(typed: string[]) {
  return createPlugin({
    name: 'test.append-on-type',
    view(scope) {
      scope.view.onDidType((text) => {
        typed.push(text)
        const end = scope.view.getSnapshot().textSnapshot.length
        scope.applyEdits([{ from: end, to: end, text: '!' }])
      })
    },
  })
}

test.each(['clear', 'replace'])(
  'a pending typed character cannot follow %s into new text',
  async (action) => {
    const typed: string[] = []
    let first = true
    editor = new Editor(host, {
      plugins: [appendOnType(typed)],
      onInitialPaint(event) {
        if (!first || event.phase !== 'text') return
        first = false
        if (action === 'clear') editor.clear()
        else editor.setText('replacement')
      },
    })
    editor.focus()
    await userEvent.keyboard('x')
    expect(editor.materializeFullText()).toBe(action === 'clear' ? '' : 'replacement')
    expect(typed).toEqual([])
    await userEvent.keyboard('y')
    expect(typed).toEqual(['y'])
    expect(editor.materializeFullText().endsWith('!')).toBe(true)
  },
)

test('a listener replacing the document stops the old typed event', async () => {
  const typed: string[] = []
  const switchDocument = createPlugin({
    name: 'test.switch-document',
    view(scope) {
      scope.view.onDidType(() => editor.setText('replacement'))
    },
  })
  editor = new Editor(host, { plugins: [switchDocument, appendOnType(typed)] })
  editor.focus()
  await userEvent.keyboard('x')
  expect(editor.materializeFullText()).toBe('replacement')
  expect(typed).toEqual([])
})

test.each(['editable', 'readonly'] as const)(
  'clear on an unfocused %s view keeps the page selection',
  (editability) => {
    editor = new Editor(host, { defaultText: 'old', editability })
    const outside = document.createElement('p')
    outside.textContent = 'outside'
    document.body.append(outside)
    const selection = document.getSelection()!
    try {
      const range = document.createRange()
      range.selectNodeContents(outside)
      selection.removeAllRanges()
      selection.addRange(range)
      expect(selection.toString()).toBe('outside')
      editor.clear()
      expect(selection.toString()).toBe('outside')
      expect(editor.materializeFullText()).toBe('')
      expect((editor.getInputElement() as HTMLTextAreaElement).value).toBe('')
    } finally {
      selection.removeAllRanges()
      outside.remove()
    }
  },
)

test.each(['fresh', 'clear'])(
  'Tab cannot accept an unpainted suggestion on %s input',
  async (state) => {
    focusEmpty('editor')
    if (state === 'clear') editor.clear()
    const suggestion = { from: 0, to: 0, text: 'invisible' }
    expect(editor.setInlineSuggestion(suggestion)).toBe(false)
    expect(editor.getKeymapContext().inlineSuggestionVisible).toBe(false)
    expect(editor.getPresentationState()).toBe('empty')
    await userEvent.keyboard('{Tab}')
    expect(editor.materializeFullText()).not.toContain('invisible')
    editor.setText('')
    expect(editor.setInlineSuggestion(suggestion)).toBe(true)
    expect(editor.getKeymapContext().inlineSuggestionVisible).toBe(true)
  },
)

test.each(emptyEditors)('a fresh %s can start with a newline', async (kind) => {
  focusEmpty(kind)
  await userEvent.keyboard('{Enter}')
  expect(editor.materializeFullText()).toBe('\n')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
})

test('read-only input stays pristine across clear until editing is enabled', async () => {
  editor = new Editor(host, { editability: 'readonly' })
  editor.focus()
  await userEvent.keyboard('a{Enter}')
  paste(editor.getInputElement())
  expect(editor.getPresentationState()).toBe('empty')
  editor.clear()
  await userEvent.keyboard('b')
  expect(editor.materializeFullText()).toBe('')
  expect(editor.getKeymapContext().writable).toBe(false)
  editor.setEditability('editable')
  await userEvent.keyboard('c')
  expect(editor.materializeFullText()).toBe('c')
})

test('detach freezes a borrowed snapshot and clear starts a new editable draft', async () => {
  const buffer = createEditorTextBuffer('ab')
  const session = createEditorBufferSession(buffer)
  session.setSelection(1)
  session.applyText('!')
  editor = new Editor(host)
  editor.focus()
  editor.attachSession(session)
  expect(editor.getSelections()[0]?.headOffset).toBe(2)
  expect(editor.getState().canUndo).toBe(true)
  editor.detachSession()
  session.undo()
  expect(buffer.materializeFullText()).toBe('ab')
  expect(editor.getKeymapContext().writable).toBe(false)
  editor.setEditability('readonly')
  editor.setEditability('editable')
  await userEvent.keyboard('x{Enter}')
  paste(editor.getInputElement())
  editor.edit({ from: 0, to: 0, text: 'x' })
  expect(editor.materializeFullText()).toBe('a!b')
  expect(editor.dispatchCommand('undo')).toBe(false)

  editor.attachSession(session)
  expect(editor.materializeFullText()).toBe('ab')
  editor.clear()
  expect(editor.getPresentationState()).toBe('empty')
  expect(editor.materializeFullText()).toBe('')
  await userEvent.keyboard('c')
  expect(editor.materializeFullText()).toBe('c')
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('')
  session.redo()
  expect(buffer.materializeFullText()).toBe('a!b')
  expect(editor.materializeFullText()).toBe('')
})

test('a render-only preview releases the pristine caret, candidate and pending host update', async () => {
  const input = focusEmpty('editor')
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  input.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '語' }))
  editor.runWhenCompositionEnds(() => editor.setText('obsolete'))
  const candidate = () => host.querySelector('.editor-virtualized-composition')
  const caret = () => host.querySelector('.editor-virtualized-caret:not([hidden])')
  expect(candidate()?.textContent).toBe('語')
  editor.setContent('preview')
  expect(candidate()).toBeNull()
  expect(caret()).toBeNull()
  expect(editor.getSelections()).toEqual([])
  input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '語' }))
  await Promise.resolve()
  expect(editor.materializeFullText()).toBe('preview')
  expect(caret()).toBeNull()
})

test('a render-only snapshot stays inert until an explicit load', async () => {
  editor = new Editor(host)
  editor.focus()
  editor.setContent('preview')
  await userEvent.keyboard('x')
  expect(editor.materializeFullText()).toBe('preview')
  editor.setText('')
  await userEvent.keyboard('y')
  expect(editor.materializeFullText()).toBe('y')
})
