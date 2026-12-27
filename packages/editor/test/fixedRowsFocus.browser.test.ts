import { afterEach, expect, test } from 'vitest'
import { commands, server } from 'vitest/browser'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { FixedRowEditor, multiCursor, type EditorOptions } from '../bench/fixedRows'

const text = 'alpha bravo charlie'
let host: HTMLDivElement
let previous: HTMLButtonElement
let editor: FixedRowEditor

function open(options: EditorOptions = {}) {
  host = document.createElement('div')
  host.style.cssText = 'width:480px;height:160px'
  previous = document.createElement('button')
  previous.textContent = 'Before'
  document.body.append(previous, host)
  previous.focus()
  editor = new FixedRowEditor(host, { defaultText: text, ...options })
}

function leaveCaret(options: EditorOptions = {}) {
  open(options)
  editor.setSelection(5)
  editor.focus()
  previous.focus()
  expect(editor.content.matches(':focus')).toBe(false)
}

afterEach(() => {
  editor.dispose()
  host.remove()
  previous.remove()
})

function read() {
  return editor.getTextSnapshot().materializeFullText()
}

async function clickAtFive() {
  const rect = editor.range(5, 6)!.getBoundingClientRect()
  const point = { x: rect.left + 1, y: rect.top + rect.height / 2 }
  await commands.proofPointerDrag(point, point)
}

function caret(offset: number) {
  const native = document.getSelection()!
  expect(native.isCollapsed).toBe(true)
  expect(native.focusNode).toBe(editor.visibleRows[0]!.element.firstChild)
  expect(native.focusOffset).toBe(offset)
  expect(editor.getSelections()).toMatchObject([{ anchorOffset: offset, headOffset: offset }])
}

test('a click at the former caret overrides a selection changed while blurred', async () => {
  leaveCaret()
  editor.setSelection(12)
  await clickAtFive()
  caret(5)
  await commands.proofType('X')
  expect(read()).toBe('alphaX bravo charlie')
})

test('the caret after setText while blurred follows the next click', async () => {
  leaveCaret()
  editor.setText('other words here')
  await clickAtFive()
  caret(5)
  await commands.proofType('X')
  expect(read()).toBe('otherX words here')
})

test('a click wins over a peer edit that moved an unfocused selection', async () => {
  const buffer = createEditorTextBuffer(text)
  const peer = createEditorBufferSession(buffer)
  leaveCaret({ session: createEditorBufferSession(buffer) })
  peer.setSelection(0)
  peer.applyText('new ')
  await clickAtFive()
  caret(5)
  await commands.proofType('X')
  expect(read()).toBe('new aXlpha bravo charlie')
})

test('Backspace after a click cannot delete the range set while blurred', async () => {
  leaveCaret()
  editor.setSelection(6, 19)
  await clickAtFive()
  caret(5)
  await commands.proofKeyPress('Backspace')
  expect(read()).toBe('alph bravo charlie')
})

test('native focus restores the logical caret before typing', async () => {
  leaveCaret()
  editor.setSelection(12)
  editor.getInputElement().focus()
  caret(12)
  await commands.proofType('X')
  expect(read()).toBe('alpha bravo Xcharlie')
})

test('tabbing into a never-focused editor restores a preset selection', async () => {
  open()
  editor.setSelection(12)
  await commands.proofKeyPress('Tab')
  expect(document.activeElement).toBe(editor.content)
  caret(12)
  await commands.proofType('X')
  expect(read()).toBe('alpha bravo Xcharlie')
})

test('a plain click on the primary caret clears all secondary carets', async () => {
  open({ plugins: [multiCursor()] })
  editor.focus()
  editor.setSelections([{ anchor: 5 }, { anchor: 12 }])
  await clickAtFive()
  caret(5)
  await commands.proofType('X')
  expect(read()).toBe('alphaX bravo charlie')
})

test('a host stopping mouseup cannot leave arrows extending the previous press', async () => {
  open()
  host.addEventListener('mouseup', (event) => event.stopPropagation())
  await clickAtFive()
  await commands.proofKeyPress('ArrowRight')
  caret(6)
  await commands.proofKeyPress('ArrowRight')
  caret(7)
  await commands.proofType('X')
  expect(read()).toBe('alpha bXravo charlie')
})

const starts = ['new', 'blurred'] as const

function prepareFocus(state: (typeof starts)[number]) {
  open()
  if (state === 'blurred') {
    editor.setSelection(2)
    editor.focus()
    previous.focus()
  }
  expect(document.activeElement).toBe(previous)
  const rect = editor.range(8, 9)!.getBoundingClientRect()
  return { x: rect.left + 1, y: rect.top + rect.height / 2 }
}

async function replaceBravo() {
  expect(document.activeElement).toBe(editor.content)
  expect(document.getSelection()?.toString()).toBe('bravo')
  expect(editor.getSelections()[0]).toMatchObject({ startOffset: 6, endOffset: 11 })
  await commands.proofType('X')
  expect(read()).toBe('alpha X charlie')
}

test.runIf(server.browser === 'chromium' && server.platform === 'darwin').each(starts)(
  'a touch hold selects a word before focus in a %s view',
  async (state) => {
    const point = prepareFocus(state)
    await commands.proofTouchHold(point.x, point.y)
    await replaceBravo()
  },
)

test.runIf(server.browser === 'firefox').each(starts)(
  'a Firefox right-click moves the caret before focus in a %s view',
  async (state) => {
    const point = prepareFocus(state)
    await commands.proofSelectionPointer('start', point, 'right')
    await commands.proofSelectionPointer('end', point, 'right')
    caret(8)
    await commands.proofType('X')
    expect(read()).toBe('alpha brXavo charlie')
  },
)

test.runIf(server.browser !== 'firefox').each(starts)(
  'a native find match survives focus in a %s view',
  async (state) => {
    prepareFocus(state)
    const page: Window & { find?(text: string): boolean } = window
    expect(page.find?.('bravo')).toBe(true)
    await new Promise((resolve) => requestAnimationFrame(resolve))
    await replaceBravo()
  },
)

test('native refocus preserves secondary carets when the browser selection is unchanged', async () => {
  open({ plugins: [multiCursor()] })
  editor.focus()
  editor.setSelections([{ anchor: 5 }, { anchor: 12 }])
  previous.focus()
  editor.getInputElement().focus()
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([5, 12])
  await commands.proofType('X')
  expect(read()).toBe('alphaX bravo Xcharlie')
})

test.runIf(server.browser === 'firefox')(
  'a right-click can return to the last visible caret after a background selection change',
  async () => {
    leaveCaret()
    editor.setSelection(12)
    const rect = editor.range(5, 6)!.getBoundingClientRect()
    const point = { x: rect.left + 1, y: rect.top + rect.height / 2 }
    await commands.proofSelectionPointer('start', point, 'right')
    await commands.proofSelectionPointer('end', point, 'right')
    caret(5)
    await commands.proofType('X')
    expect(read()).toBe('alphaX bravo charlie')
  },
)

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofLeaveFrame(): Promise<void>
  }
}

async function findBeforeFocus() {
  const buffer = createEditorTextBuffer(text)
  const peer = createEditorBufferSession(buffer)
  open({ session: createEditorBufferSession(buffer) })
  editor.setSelection(2)
  editor.focus()
  if (server.browser === 'firefox') previous.focus()
  else await commands.proofLeaveFrame()
  const page: Window & { find?(value: string): boolean } = window
  expect(page.find?.('bravo')).toBe(true)
  expect(document.getSelection()?.toString()).toBe('bravo')
  expect(editor.content.matches(':focus')).toBe(false)
  return peer
}

async function focusAfterFind() {
  editor.focus()
  // On WebKit, typing immediately after switching frames can deliver only
  // keyup to the test iframe, even when its caret is already correct.
  await expect
    .poll(() => document.hasFocus() && document.activeElement === editor.content)
    .toBe(true)
  await frame()
}

test.each(['layout', 'plugin', 'peer'])(
  'a pending find selection survives a %s redraw before focus',
  async (action) => {
    const peer = await findBeforeFocus()
    if (action === 'layout') editor.requestLayout()
    if (action === 'plugin') editor.addPlugin(multiCursor())
    if (action === 'peer') {
      peer.setSelection(text.length)
      peer.applyText('!')
    }
    await focusAfterFind()
    await commands.proofType('X')
    expect(read()).toBe('alpha X charlie' + (action === 'peer' ? '!' : ''))
  },
)

test('a pending match follows peer edits before it and survives more than one redraw', async () => {
  const peer = await findBeforeFocus()
  peer.setSelection(0)
  peer.applyText('new ')
  editor.requestLayout()
  await focusAfterFind()
  await commands.proofType('X')
  expect(read()).toBe('new alpha X charlie')
})

test.each(['selection', 'document'])(
  'an explicit host %s supersedes a pending browser match',
  async (change) => {
    await findBeforeFocus()
    editor.requestLayout()
    if (change === 'document') editor.setText('replacement')
    else editor.setSelection(12)
    await focusAfterFind()
    caret(change === 'document' ? 0 : 12)
    await commands.proofType('X')
    expect(read()).toBe(change === 'document' ? 'Xreplacement' : 'alpha bravo Xcharlie')
  },
)

test.each(['pointerdown', 'mousedown'])(
  'an outer %s handler can place the caret then focus the editor',
  async (eventName) => {
    leaveCaret()
    host.addEventListener(eventName, (event) => {
      event.preventDefault()
      editor.setSelection(12)
      editor.focus()
    })
    await clickAtFive()
    caret(12)
    await commands.proofType('X')
    expect(read()).toBe('alpha bravo Xcharlie')
  },
)

test('a canceled pointer cannot replace a later focus selection', async () => {
  leaveCaret()
  editor.setSelection(12)
  const { left, top, height } = editor.range(5, 6)!.getBoundingClientRect()
  const init = { bubbles: true, clientX: left + 1, clientY: top + height / 2, pointerId: 42 }
  editor.content.dispatchEvent(new PointerEvent('pointerdown', init))
  editor.content.dispatchEvent(new PointerEvent('pointercancel', init))
  editor.focus()
  caret(12)
  await commands.proofType('X')
  expect(read()).toBe('alpha bravo Xcharlie')
})

function oldWord() {
  open()
  editor.focus()
  editor.setSelection(6, 11)
  previous.focus()
  editor.setSelection(12)
  const rect = editor.range(8, 9)!.getBoundingClientRect()
  return { x: rect.left + 1, y: rect.top + rect.height / 2 }
}

test.runIf(server.browser === 'firefox')(
  'right-clicking a highlighted word takes precedence over a background caret change',
  async () => {
    const point = oldWord()
    await commands.proofSelectionPointer('start', point, 'right')
    await commands.proofSelectionPointer('end', point, 'right')
    await replaceBravo()
  },
)

test.runIf(server.browser === 'chromium' && server.platform === 'darwin')(
  'touching a highlighted word takes precedence over a background caret change',
  async () => {
    const point = oldWord()
    await commands.proofTouchHold(point.x, point.y)
    await replaceBravo()
  },
)

async function contextClickAt(offset: number) {
  const rect = editor.range(offset, offset + 1)!.getBoundingClientRect()
  const point = { x: rect.left + 1, y: rect.top + rect.height / 2 }
  await commands.proofSelectionPointer('start', point, 'right')
  await commands.proofSelectionPointer('end', point, 'right')
  await new Promise((resolve) => requestAnimationFrame(resolve))
}

async function copyAfterScroll(top: number, command: 'none' | 'repeat' | 'move') {
  const source = (text + '\n').repeat(500)
  open({ defaultText: source })
  editor.focus()
  editor.setSelection(0, source.length, { reveal: false })
  previous.focus()
  if (command === 'repeat') editor.setSelection(0, source.length, { reveal: false })
  if (command === 'move') editor.setSelection(12)
  editor.setScrollPosition({ top })
  await frame()
  await frame()
  const row = top === 0 ? 0 : 37
  await contextClickAt(editor.getTextSnapshot().lineStart(row) + 8)
  expect(editor.getSelections()[0]).toMatchObject({ startOffset: 0, endOffset: source.length })
  const clipboard = new DataTransfer()
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboard })
  editor.content.dispatchEvent(event)
  expect(clipboard.getData('text/plain') === source).toBe(true)
}

test.each([0, 640, 660, 680, 700, 720])(
  'a context click inside a clipped selection keeps unmounted endpoints after scrolling %i px',
  (top) => copyAfterScroll(top, 'none'),
)

test.each(['repeat', 'move'] as const)(
  'a host selection change (%s) cannot truncate a clipped range to mounted text',
  (command) => copyAfterScroll(700, command),
)

test('a context click on an unchanged primary range keeps secondary selections', async () => {
  open({ plugins: [multiCursor()] })
  editor.focus()
  editor.setSelections([
    { anchor: 6, head: 11 },
    { anchor: 12, head: 19 },
  ])
  previous.focus()
  await contextClickAt(8)
  expect(editor.getSelections().map((s) => s.headOffset)).toEqual([11, 19])
})

function frame() {
  return new Promise((resolve) => requestAnimationFrame(resolve))
}

test.each(['peer', 'local'])(
  'a context click after a %s edit keeps both ends of the original logical selection',
  async (author) => {
    const source = 'alpha bravo\nmiddle words here\nlast line'
    const buffer = createEditorTextBuffer(source)
    const peer = createEditorBufferSession(buffer)
    open({ session: createEditorBufferSession(buffer) })
    editor.focus()
    editor.setSelection(6, 34)
    previous.focus()
    if (author === 'peer') {
      peer.setSelection(0)
      peer.applyText('new ')
    } else {
      editor.edit({ from: 0, to: 0, text: 'new ' })
    }
    await frame()
    expect(editor.getSelections()[0]).toMatchObject({ startOffset: 10, endOffset: 38 })
    await contextClickAt(read().indexOf('words') + 2)
    expect(editor.getSelections()[0]).toMatchObject({ startOffset: 10, endOffset: 38 })
    await commands.proofType('X')
    expect(read()).toBe('new ' + source.slice(0, 6) + 'X' + source.slice(34))
  },
)

async function moveToOtherInput() {
  const field = document.createElement('input')
  previous.after(field)
  try {
    const rect = field.getBoundingClientRect()
    const point = { x: rect.left + 5, y: rect.top + rect.height / 2 }
    await commands.proofPointerDrag(point, point)
    await commands.proofType('query')
    expect(field.value).toBe('query')
    await commands.proofKeyPress('Tab')
  } finally {
    field.remove()
  }
}

async function selectOutsideText() {
  document.getSelection()?.selectAllChildren(previous)
  await frame()
  await frame()
  await focusAfterFind()
}

test.each([true, false])(
  'an abandoned find match cannot replace text after typing outside (redraw %s)',
  async (redraw) => {
    await findBeforeFocus()
    if (redraw) editor.requestLayout()
    await moveToOtherInput()
    await commands.proofType('X')
    expect(read()).toBe('alXpha bravo charlie')
  },
)

test.each([true, false])(
  'an abandoned find match cannot replace text after another page selection (redraw %s)',
  async (redraw) => {
    await findBeforeFocus()
    if (redraw) editor.requestLayout()
    await selectOutsideText()
    await commands.proofType('X')
    expect(read()).toBe('alXpha bravo charlie')
  },
)

test('a pointer press canceled by the host cannot affect later Tab focus', async () => {
  const point = oldWord()
  host.addEventListener('pointerdown', (event) => event.preventDefault())
  host.addEventListener('mousedown', (event) => event.preventDefault())
  await commands.proofPointerDrag(point, point)
  await commands.proofKeyPress('Tab')
  caret(12)
  await commands.proofType('X')
  expect(read()).toBe('alpha bravo Xcharlie')
})

test.each(['touchstart', 'touchend'])(
  'a canceled %s cannot leave a stale word hit for the next focus',
  async (type) => {
    const { x, y } = oldWord()
    host.addEventListener(type, (event) => event.preventDefault(), { passive: false })
    editor.content.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerType: 'touch',
        clientX: x,
        clientY: y,
      }),
    )
    editor.content.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
    editor.content.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true }))
    editor.focus()
    caret(12)
    await commands.proofType('X')
    expect(read()).toBe('alpha bravo Xcharlie')
  },
)

async function findAfterSelectAll(source: string, scroll?: number) {
  open({ defaultText: source })
  editor.focus()
  editor.setSelection(0, source.length, { reveal: false })
  if (server.browser === 'firefox') previous.focus()
  else await commands.proofLeaveFrame()
  editor.setSelection(12)
  if (scroll !== undefined) {
    editor.setScrollPosition({ top: scroll })
    await frame()
    await frame()
  }
  const page: Window & {
    find?(value: string, matchCase: boolean, backwards: boolean, wrap: boolean): boolean
  } = window
  expect(page.find?.('bravo', false, false, true)).toBe(true)
  expect(document.getSelection()?.toString()).toBe('bravo')
  expect(editor.content.matches(':focus')).toBe(false)
}

// Firefox starts Find beyond the current native selection. Its match is
// in the last mounted row of the large case below.
test.runIf(server.browser !== 'firefox')(
  'a fresh Find match replaces a displaced Select All across a redraw',
  async () => {
    await findAfterSelectAll(text)
    editor.requestLayout()
    await contextClickAt(8)
    await replaceBravo()
  },
)

test.runIf(server.browser !== 'firefox')(
  'another host move after Find cannot revive a displaced Select All',
  async () => {
    await findAfterSelectAll(text)
    editor.setSelection(19)
    await contextClickAt(8)
    const selected = editor.getSelections()[0]!
    if (!selected.collapsed) expect(selected).toMatchObject({ startOffset: 6, endOffset: 11 })
    await commands.proofType('X')
    const expected = selected.collapsed
      ? text.slice(0, selected.headOffset) + 'X' + text.slice(selected.headOffset)
      : 'alpha X charlie'
    expect(read()).toBe(expected)
  },
)

test.each([false, true])(
  'a native Find that scrolls past the viewport copies only its match after Select All (layout %s)',
  async (redraw) => {
    const line = 'alpha other charlie\n'
    const source = line.repeat(39) + text + '\n' + line.repeat(460)
    await findAfterSelectAll(source, redraw ? 700 : undefined)
    if (redraw) editor.requestLayout()
    await frame()
    await frame()
    const index = source.indexOf('bravo')
    // In a background frame Chromium finds the text without scrolling it
    // into the viewport. Bring it under the pointer before right-clicking.
    const bounds = editor.scrollElement.getBoundingClientRect()
    const match = () => editor.range(index, index + 1)?.getBoundingClientRect()
    if ((match()?.top ?? Infinity) >= bounds.bottom) editor.setScrollPosition({ top: 700 })
    await expect.poll(() => match()?.top, { timeout: 2000 }).toBeLessThan(bounds.bottom)
    expect(match()!.top).toBeGreaterThanOrEqual(bounds.top)
    await contextClickAt(index + 2)
    expect(editor.getSelections()[0]).toMatchObject({ startOffset: index, endOffset: index + 5 })
    const clipboard = new DataTransfer()
    const copy = new Event('copy', { bubbles: true, cancelable: true })
    Object.defineProperty(copy, 'clipboardData', { value: clipboard })
    editor.content.dispatchEvent(copy)
    expect(clipboard.getData('text/plain') === 'bravo').toBe(true)
    await commands.proofType('X')
    expect(read() === source.replace('bravo', 'X')).toBe(true)
  },
)

function tryBlockedFocus(state: 'inert' | 'hidden') {
  if (state === 'inert') host.inert = true
  else host.style.visibility = 'hidden'
  try {
    editor.focus()
    expect(editor.content.matches(':focus')).toBe(false)
  } finally {
    host.inert = false
    host.style.visibility = ''
  }
}

test.runIf(server.browser !== 'firefox').each(['inert', 'hidden'] as const)(
  'failed focus preserves Find over an old Select All when the panel is %s',
  async (state) => {
    await findAfterSelectAll(text)
    tryBlockedFocus(state)
    await contextClickAt(8)
    await replaceBravo()
  },
)

test('failed focus cannot consume the newer of two Find matches', async () => {
  await findBeforeFocus()
  editor.requestLayout()
  const page: Window & { find?(text: string): boolean } = window
  expect(page.find?.('charlie')).toBe(true)
  expect(document.getSelection()?.toString()).toBe('charlie')
  expect(editor.content.matches(':focus')).toBe(false)
  tryBlockedFocus('inert')
  await focusAfterFind()
  await commands.proofType('X')
  expect(read()).toBe('alpha bravo X')
})

test('redundant focus cannot discard a native selection before selectionchange', async () => {
  open()
  editor.setSelection(2)
  editor.focus()
  const node = editor.visibleRows[0]!.element.firstChild!
  document.getSelection()!.setBaseAndExtent(node, 6, node, 11)
  editor.focus()
  await commands.proofType('X')
  expect(read()).toBe('alpha X charlie')
})

test.each(['cleared', 'copy', 'copy then wait', 'outside'])(
  'focus restores the browser caret after page selection changes (%s)',
  async (action) => {
    open()
    editor.setSelection(5)
    editor.focus()
    const outside = document.createElement('p')
    outside.textContent = 'outside'
    host.after(outside)
    const native = document.getSelection()!
    const preventCopy = (event: Event) => event.preventDefault()
    document.addEventListener('copy', preventCopy, true)
    try {
      if (action !== 'cleared') native.selectAllChildren(outside)
      if (action === 'copy' || action === 'copy then wait') document.execCommand('copy')
      if (action !== 'outside') native.removeAllRanges()
      if (action === 'copy then wait') {
        await frame()
        await frame()
      }
      expect(editor.content.matches(':focus')).toBe(true)
      expect(editor.getSelections()[0]!.headOffset).toBe(5)
      editor.focus()
      const caretNode = native.focusNode
      const caretOffset = native.focusOffset
      await commands.proofType('X')
      expect(read()).toBe('alphaX bravo charlie')
      expect(caretNode).toBe(editor.visibleRows[0]!.element.firstChild)
      expect(caretOffset).toBe(5)
    } finally {
      document.removeEventListener('copy', preventCopy, true)
      outside.remove()
    }
  },
)
