import { afterEach, expect, test } from 'vitest'
import { commands, server } from 'vitest/browser'
import { FixedRowEditor, basicSetup, folding } from '../bench/fixedRows'

const source = 'alpha bravo charlie'
const moved = ' bravo alphacharlie'
let editor: FixedRowEditor
let host: HTMLDivElement

function open(initial = source) {
  host = document.createElement('div')
  host.style.cssText = 'width:480px;height:160px'
  document.body.append(host)
  editor = new FixedRowEditor(host, { defaultText: initial })
  editor.setSelection(0, 5)
  editor.focus()
}

afterEach(() => {
  editor.dispose()
  host.remove()
})

function point(offset: number) {
  const rect = editor.range(offset, offset + 1)!.getBoundingClientRect()
  return { x: rect.left + 1, y: rect.top + rect.height / 2 }
}

function text() {
  return editor.getTextSnapshot().materializeFullText()
}

function drag(type: string, offset: number, dataTransfer: DataTransfer, copy = false) {
  const { x, y } = point(offset)
  const event = new DragEvent(type, {
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
    dataTransfer,
    ctrlKey: copy,
  })
  editor.content.firstElementChild!.dispatchEvent(event)
}

test('a native drag moves the selected text with one undo entry', async () => {
  open()
  // On macOS a quick drag in WebKit starts a fresh selection.
  await commands.proofPointerDrag(point(2), point(12), 400)
  expect(text()).toBe(moved)
  expect(editor.undo()).toBe(true)
  expect(text()).toBe(source)
  expect(editor.undo()).toBe(false)
  expect(editor.redo()).toBe(true)
  expect(text()).toBe(moved)
})

test('dropping inside the dragged selection is a no-op, and copy keeps the original', () => {
  open()
  const transfer = new DataTransfer()
  drag('dragstart', 2, transfer)
  drag('drop', 3, transfer)
  drag('dragend', 3, transfer)
  expect(text()).toBe(source)
  expect(editor.getState().canUndo).toBe(false)
  drag('dragstart', 2, transfer)
  drag('drop', 12, transfer, true)
  drag('dragend', 12, transfer)
  expect(text()).toBe('alpha bravo alphacharlie')
  expect(editor.undo()).toBe(true)
  expect(text()).toBe(source)
})

test('a drag from a replaced document cannot delete or insert in its successor', () => {
  open()
  const transfer = new DataTransfer()
  drag('dragstart', 2, transfer)
  editor.setText('replacement')
  drag('drop', 4, transfer)
  drag('dragend', 4, transfer)
  expect(text()).toBe('replacement')
  expect(editor.getState().canUndo).toBe(false)
})

test('an external plain-text drop uses the indicated insertion point', () => {
  open()
  const transfer = new DataTransfer()
  transfer.setData('text/plain', 'remote ')
  drag('drop', 6, transfer)
  expect(text()).toBe('alpha remote bravo charlie')
  expect(editor.undo()).toBe(true)
  expect(text()).toBe(source)
})

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofSelectionWheel(delta: number): Promise<void>
    proofSelectionPointer(
      action: 'start' | 'move' | 'end',
      point: { x: number; y: number },
      button?: 'left' | 'right',
    ): Promise<void>
  }
}

const documentText = 'abc\n'.repeat(1000) + 'tail'
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

function endpoint(end: number) {
  if (end === 0) return point(0)
  const rect = editor.range(end - 1, end)!.getBoundingClientRect()
  return { x: rect.right + 3, y: rect.top + rect.height / 2 }
}

async function scrollToEdge(end: number) {
  editor.setScrollPosition({ top: end === 0 ? 0 : editor.scrollElement.scrollHeight })
  await frame()
  await frame()
  expect(editor.visibleRows.some((row) => row.start <= end && row.end >= end)).toBe(true)
}

const directions = [
  { start: 410, end: documentText.length },
  { start: 2810, end: 0 },
]

test.each(directions)(
  'Shift-click from an offscreen caret at $start to $end keeps its anchor',
  async ({ start, end }) => {
    open(documentText)
    editor.setSelection(start)
    await scrollToEdge(end)
    const target = endpoint(end)
    await commands.proofKeyDown('Shift')
    try {
      await commands.proofPointerDrag(target, target)
    } finally {
      await commands.proofKeyUp('Shift')
    }
    await frame()
    expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: start, headOffset: end })
    await commands.proofKeyPress('Backspace')
    expect(text()).toBe(end === 0 ? documentText.slice(start) : documentText.slice(0, start))
  },
)

test.each(directions)(
  'menu Select All from a clipped caret at $start includes both ends',
  async ({ start, end }) => {
    open(documentText)
    editor.setSelection(start)
    await scrollToEdge(end)
    document.execCommand('selectAll')
    await frame()
    expect(editor.getSelections()[0]).toMatchObject({
      startOffset: 0,
      endOffset: documentText.length,
    })
    await commands.proofType('X')
    expect(text()).toBe('X')
  },
)

async function beginSelectionDrag(start: number, end: number) {
  open(documentText)
  const top = (Math.floor(start / 4) - 3) * editor.lineHeight
  editor.setSelection(start)
  editor.setScrollPosition({ top })
  await frame()
  const press = point(start)
  const direction = end === 0 ? -1 : 1
  const moving = { x: press.x, y: press.y + direction * editor.lineHeight * 2 }
  await commands.proofSelectionPointer('start', press)
  return { direction, moving, top }
}

// Native wheel distances vary by engine. Stop after crossing the overscan
// with real wheel events, even when a single large delta gets capped.
async function wheelBy(distance: number) {
  const direction = Math.sign(distance)
  const start = editor.getScrollPosition().top
  const traveled = () => direction * (editor.getScrollPosition().top - start)
  for (let i = 0; i < 90; i++) {
    if (traveled() >= Math.abs(distance)) return
    await commands.proofSelectionWheel(direction * 600)
    await frame()
  }
  expect(traveled()).toBeGreaterThanOrEqual(Math.abs(distance))
}

test.each(directions)(
  'dragging from $start across recycled rows to $end retains the press offset',
  async ({ start, end }) => {
    const { direction, moving, top } = await beginSelectionDrag(start, end)
    let target = moving
    try {
      await commands.proofSelectionPointer('move', moving)
      await frame()
      editor.setScrollPosition({ top: top + direction * 6000 })
      await frame()
      await frame()
      await commands.proofSelectionPointer('move', { x: moving.x - 1, y: moving.y })
      await frame()
      expect(editor.getSelections()[0]?.anchorOffset).toBe(start)
      await scrollToEdge(end)
      target = endpoint(end)
    } finally {
      await commands.proofSelectionPointer('end', target)
    }
    await frame()
    expect(editor.getSelections()[0]).toMatchObject({ anchorOffset: start, headOffset: end })
  },
)

test.each(directions)(
  'the drag anchor at $start survives wheel scrolling and direction changes',
  async ({ start, end }) => {
    const { direction, moving, top } = await beginSelectionDrag(start, end)
    try {
      await commands.proofSelectionPointer('move', moving)
      await frame()
      await wheelBy(direction * 3200)
      expect(Math.abs(editor.getScrollPosition().top - top)).toBeGreaterThan(3000)
      await commands.proofSelectionPointer('move', { x: moving.x + 1, y: moving.y })
      await frame()
      expect(editor.getSelections()[0]?.anchorOffset).toBe(start)
      await expect
        .poll(() => Math.abs(editor.getSelections()[0]!.headOffset - start), { timeout: 2000 })
        .toBeGreaterThan(300)
      await wheelBy(-direction * 600)
      await frame()
    } finally {
      await commands.proofSelectionPointer('end', moving)
    }
    await frame()
    expect(editor.getSelections()[0]?.anchorOffset).toBe(start)
  },
)

async function contextPress(offset: number, control: boolean, held?: () => Promise<void>) {
  const where = point(offset)
  const button = control ? 'left' : 'right'
  if (control) await commands.proofKeyDown('Control')
  try {
    await commands.proofSelectionPointer('start', where, button)
    await held?.()
  } finally {
    await commands.proofSelectionPointer('end', where, button)
    if (control) await commands.proofKeyUp('Control')
  }
}

// The macOS Firefox driver opens a context menu without selecting a word.
const nativeMacClick = server.platform === 'darwin' && server.browser !== 'firefox'

test.runIf(nativeMacClick)(
  'macOS right-click selects the folded heading alone before Backspace',
  async () => {
    open('heading\n  hidden')
    editor.addPlugin(folding({ gutter: false }))
    expect(editor.dispatchCommand('fold')).toBe(true)
    editor.setSelection(0)
    await contextPress(3, false)
    await expect.poll(() => editor.getSelections()[0]?.headOffset, { timeout: 1500 }).toBe(7)
    expect(editor.getSelections()[0]?.anchorOffset).toBe(0)
    await commands.proofKeyPress('Backspace')
    expect(text()).toBe('\n  hidden')
  },
)

test.runIf(nativeMacClick)(
  'macOS Control-click selects the full word under the pointer',
  async () => {
    open('first heading here')
    editor.setSelection(0)
    await contextPress(10, true)
    await expect.poll(() => editor.getSelections()[0]?.headOffset, { timeout: 1500 }).toBe(13)
    expect(editor.getSelections()[0]?.anchorOffset).toBe(6)
  },
)

test.runIf(server.platform === 'darwin').each([false, true])(
  'macOS menu Select All survives a context click with Control held (%s)',
  async (control) => {
    const large = 'row\n'.repeat(5000)
    open(large)
    editor.setSelection(0)
    const all = async () => {
      expect(document.execCommand('selectAll')).toBe(true)
      await expect
        .poll(() => editor.getSelections()[0]?.headOffset, { timeout: 1500 })
        .toBe(large.length)
      expect(editor.getSelections()[0]!.anchorOffset).toBe(0)
    }
    if (control) await contextPress(6, true, all)
    else {
      await contextPress(6, false)
      await all()
    }
  },
)

test('dragging from the fold gutter preserves the press through wheel scrolling and Backspace', async () => {
  const source = Array.from({ length: 1000 }, (_, i) => 'line' + i).join('\n')
  open(source)
  editor.setPlugins(basicSetup)
  editor.setSelection(0)
  const box = editor.content.getBoundingClientRect()
  const press = { x: box.left + 3, y: box.top + 50 }
  const anchor = editor.getTextSnapshot().lineStart(2)
  const end = { x: press.x + 63, y: press.y + 42 }
  await commands.proofSelectionPointer('start', press)
  try {
    await commands.proofSelectionPointer('move', { x: press.x + 60, y: press.y + 40 })
    await frame()
    await wheelBy(3000)
    await commands.proofSelectionPointer('move', { x: end.x - 1, y: end.y })
    await frame()
  } finally {
    await commands.proofSelectionPointer('end', end)
  }
  await frame()
  const { anchorOffset, headOffset } = editor.getSelections()[0]!
  expect(anchorOffset).toBe(anchor)
  expect(headOffset - anchor).toBeGreaterThan(500)
  await commands.proofKeyPress('Backspace')
  expect(text() === source.slice(0, anchor) + source.slice(headOffset)).toBe(true)
  expect(editor.undo()).toBe(true)
  expect(text()).toBe(source)
})

test.runIf(nativeMacClick)(
  'a context click in editable padding cannot select hidden text',
  async () => {
    open('heading\n  hidden')
    editor.addPlugin(folding({ gutter: false }))
    expect(editor.dispatchCommand('fold')).toBe(true)
    editor.content.style.paddingLeft = '16px'
    editor.setSelection(0)
    const box = editor.content.getBoundingClientRect()
    const location = { x: box.left + 6, y: box.top + 10 }
    await commands.proofSelectionPointer('start', location, 'right')
    await commands.proofSelectionPointer('end', location, 'right')
    await frame()
    await frame()
    expect(editor.getSelections()[0]!.endOffset).toBeLessThanOrEqual(7)
  },
)
