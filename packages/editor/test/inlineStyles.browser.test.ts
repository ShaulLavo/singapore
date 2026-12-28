import { inlineReplacements } from '../src/inlineReplacements'
import { expect, test } from 'vitest'
import { commands } from 'vitest/browser'
import { createDocumentSession } from '@singapore-editor/core'
import { Editor } from '../src/editor/Editor'
import type { InlineReplacementSpec } from '../src/text/inlineMap'
import '../src/style.css'

const mark = (id: string, startIndex: number, endIndex: number): InlineReplacementSpec => ({
  id,
  startIndex,
  endIndex,
  text: '',
  reveal: 'never',
})

test.each([false, true])(
  'skips hidden marker chains and deletes a chip with visual arrows %s',
  async (rtlMoveVisually) => {
    const host = document.createElement('div')
    host.style.cssText = 'display:flex;width:390px;height:200px'
    document.body.append(host)
    const editor = new Editor(host, { rtlMoveVisually })
    try {
      editor.setText('a***bold***')
      const preview = editor.add(
        inlineReplacements(
          () => [
            mark('open1', 1, 2),
            mark('open2', 2, 4),
            mark('close1', 8, 10),
            mark('close2', 10, 11),
          ],
          { trigger: 'edit' },
        ),
      )
      editor.setSelection(0)
      editor.focus()
      await expect
        .poll(() => host.querySelector('[data-editor-virtual-row="0"]')?.textContent)
        .toBe('abold')
      await commands.proofKeyPress('ArrowRight')
      expect(editor.getSelections()[0]?.headOffset).toBe(rtlMoveVisually ? 4 : 1)
      await commands.proofKeyPress('ArrowRight')
      expect(editor.getSelections()[0]?.headOffset).toBe(5)

      const session = createDocumentSession('**@file**\nxyz')
      session.setSelection(9)
      session.addSelection(13)
      editor.attachSession(session)
      preview.replace(
        inlineReplacements(
          ({ textSnapshot }) =>
            textSnapshot.length >= 9 && textSnapshot.readRange(0, 9) === '**@file**'
              ? [
                  mark('open', 0, 2),
                  mark('close', 7, 9),
                  { ...mark('chip', 2, 7), text: '@file', atomic: true },
                ]
              : [],
          { trigger: 'edit' },
        ),
      )
      await expect
        .poll(() => host.querySelector('[data-editor-virtual-row="0"]')?.textContent)
        .toBe('@file')
      editor.focus()
      await commands.proofKeyPress('Backspace')
      expect(editor.materializeFullText()).toBe('****\nxy')
    } finally {
      editor.dispose()
      host.remove()
    }
  },
)

test('wraps a padded source-backed box and keeps its native caret targets', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:160px;height:250px'
  const style = document.createElement('style')
  style.textContent =
    '.test-inline-style { font: 700 1.28em serif; padding: 0 0.8em; background: #bcf }\n' +
    '.test-inline-style[data-editor-inline-clip~="start"] { padding-left: 0 }\n' +
    '.test-inline-style[data-editor-inline-clip~="end"] { padding-right: 0 }'
  document.body.append(style, host)
  const editor = new Editor(host, { wordWrap: true, wordWrapBreak: 'word', fontSize: 14 })
  const body = 'AVAVAVAVAVAVAVAVAVAVAVAVAVAVAVAVAVAVAVAV'
  const text = `**${body}**\nlast`
  try {
    editor.setText(text)
    editor.setSelection(text.length)
    editor.add(
      inlineReplacements(
        () => [
          { ...mark('open', 0, 2), groupId: 'bold', reveal: 'touch' },
          { ...mark('close', body.length + 2, body.length + 4), groupId: 'bold', reveal: 'touch' },
          {
            ...mark('style', 2, body.length + 2),
            className: 'test-inline-style',
            passthrough: true,
            wrap: 'text',
          },
        ],
        { trigger: 'edit' },
      ),
    )
    const boxes = () =>
      Array.from(host.querySelectorAll<HTMLElement>('.test-inline-style[data-editor-inline-run]'))
    await expect
      .poll(() =>
        boxes()
          .map((box) => box.textContent)
          .join(''),
      )
      .toBe(body)
    const first = boxes()[0]!
    expect(boxes().length).toBeGreaterThan(2)
    expect(first.dataset.editorInlineClip).toBe('end')
    expect(boxes().at(-1)?.dataset.editorInlineClip).toBe('start')
    const scroller = host.querySelector<HTMLElement>('.editor-virtualized')!
    const right = scroller.getBoundingClientRect().left + scroller.clientWidth
    for (const box of boxes())
      expect(box.getBoundingClientRect().right).toBeLessThanOrEqual(right + 0.5)

    const caret = document.createRange()
    caret.setStart(first.firstChild!, 4)
    caret.collapse(true)
    const point = caret.getBoundingClientRect()
    const row = first.closest('[data-editor-virtual-row]')!.getBoundingClientRect()
    const mouse = { x: point.left, y: row.top + row.height / 2 }
    await commands.proofPointerDrag(mouse, mouse)
    await expect.poll(() => editor.getSelections()[0]?.headOffset).toBe(6)
    await expect
      .poll(() => host.querySelector('[data-editor-virtual-row="0"]')?.textContent)
      .toMatch(/^\*\*/)
    expect(getComputedStyle(boxes()[0]!).fontWeight).toBe('700')

    editor.setSelection(text.length)
    const lineCount = boxes().length
    editor.update({ fontSize: 26 })
    expect(boxes().length).toBeGreaterThan(lineCount)
  } finally {
    editor.dispose()
    host.remove()
    style.remove()
  }
})

test('preserves edge carets and accounts for hidden markers before forward atomic deletion', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:390px;height:200px'
  document.body.append(host)
  const editor = new Editor(host)
  try {
    editor.setText('**a**')
    const preview = editor.add(
      inlineReplacements(() => [mark('open', 0, 2), mark('close', 3, 5)], {
        trigger: 'edit',
      }),
    )
    editor.setSelection(2)
    editor.focus()
    await commands.proofKeyPress('Backspace')
    expect(editor.getSelections()[0]?.headOffset).toBe(2)
    editor.setSelection(3)
    await commands.proofKeyPress('Delete')
    expect(editor.materializeFullText()).toBe('**a**')
    expect(editor.getSelections()[0]?.headOffset).toBe(3)

    const text = '**@a.ts@b.ts**'
    editor.setText(text)
    preview.replace(
      inlineReplacements(
        ({ textSnapshot }) =>
          textSnapshot.length === text.length
            ? [
                mark('open', 0, 2),
                mark('close', 12, 14),
                { ...mark('first', 2, 7), text: '@a.ts', atomic: true },
                { ...mark('second', 7, 12), text: '@b.ts', atomic: true },
              ]
            : [],
        { trigger: 'edit' },
      ),
    )
    editor.setSelection(7)
    await commands.proofKeyPress('Delete')
    expect(editor.materializeFullText()).toBe('**@a.ts**')
    expect(editor.dispatchCommand('undo')).toBe(true)
    editor.setSelection(0)
    await commands.proofKeyPress('Delete')
    expect(editor.materializeFullText()).toBe('**@b.ts**')
  } finally {
    editor.dispose()
    host.remove()
  }
})

test('measures a combined row decoration on the monospace path', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:500px;height:160px'
  const style = document.createElement('style')
  style.textContent = '.test-metric-decoration { font-size: 2em; }'
  document.body.append(host, style)
  const editor = new Editor(host, { fontFamily: 'monospace', fontSize: 14 })
  try {
    editor.setText('abcdefgh')
    editor.setRowDecorations(new Map([[0, { className: 'test-paint-decoration' }]]))
    editor.addPlugin({
      activate: (context) =>
        context.registerDecorationContribution({
          createContribution: (decoration) => {
            decoration.setRowDecorations(
              'metric-test',
              new Map([
                [
                  0,
                  {
                    className: 'test-metric-decoration',
                    affectsMetrics: true,
                  },
                ],
              ]),
            )
            return { dispose: () => decoration.clearRowDecorations('metric-test') }
          },
        }),
    })
    const selector = '.test-paint-decoration.test-metric-decoration[data-editor-virtual-row="0"]'
    await expect.poll(() => host.querySelector(selector)?.textContent).toBe('abcdefgh')
    const row = host.querySelector<HTMLElement>(selector)!
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    const text = walker.nextNode()!
    const range = document.createRange()
    range.setStart(text, 4)
    range.collapse(true)
    const point = { x: range.getBoundingClientRect().left, y: row.getBoundingClientRect().top + 5 }
    await commands.proofPointerDrag(point, point)
    expect(editor.getSelections()[0]?.headOffset).toBe(4)
  } finally {
    editor.dispose()
    host.remove()
    style.remove()
  }
})

test.each(['compositionend', 'beforeinput'] as const)(
  'keeps textarea preedit outside the source and styles the %s commit at the closing marker',
  async (commit) => {
    const host = document.createElement('div')
    host.style.cssText = 'display:flex;width:390px;height:160px'
    document.body.append(host)
    const editor = new Editor(host, { inputRoute: 'textarea' })
    const session = createDocumentSession('**bold**')
    try {
      editor.attachSession(session)
      editor.add(
        inlineReplacements(() => [
          mark('open', 0, 2),
          mark('close', 6, 8),
          { ...mark('style', 2, 6), passthrough: true, className: 'test-ime-style', wrap: 'text' },
        ]),
      )
      editor.setSelection(6)
      editor.focus()
      const input = editor.getInputElement()
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      input.dispatchEvent(new CompositionEvent('compositionupdate', { data: '日', bubbles: true }))
      expect(editor.materializeFullText()).toBe('**bold**')
      if (commit === 'beforeinput') {
        input.dispatchEvent(
          new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            data: '日本',
            inputType: 'insertFromComposition',
          }),
        )
      }
      input.dispatchEvent(new CompositionEvent('compositionend', { data: '日本', bubbles: true }))
      expect(editor.materializeFullText()).toBe('**bold日本**')
      await expect
        .poll(() => host.querySelector('.test-ime-style[data-editor-inline-run]')?.textContent)
        .toBe('bold日本')
    } finally {
      editor.dispose()
      host.remove()
    }
  },
)

function isOverlayTextNode(node: Node): boolean {
  const parent = node.parentElement
  return Boolean(parent?.closest('.editor-virtualized-hidden-character-layer'))
}

function rowTextContent(row: HTMLElement | null): string {
  if (!row) return ''
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  let out = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (isOverlayTextNode(node)) continue
    out += node.textContent ?? ''
  }
  return out
}

function domTextRect(row: HTMLElement, startOffset: number, endOffset: number): DOMRect {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  let seen = 0
  let startNode: Node | null = null
  let startLocal = 0
  let endNode: Node | null = null
  let endLocal = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (isOverlayTextNode(node)) continue
    const length = node.textContent?.length ?? 0
    if (!startNode && startOffset <= seen + length) {
      startNode = node
      startLocal = startOffset - seen
    }
    if (!endNode && endOffset <= seen + length) {
      endNode = node
      endLocal = endOffset - seen
      break
    }
    seen += length
  }
  const range = document.createRange()
  range.setStart(startNode!, startLocal)
  range.setEnd(endNode!, endLocal)
  return range.getBoundingClientRect()
}

test('paints backwards range, multi-caret, hidden chars, cursor-line, BiDi, and clear on revealed DOM', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:480px;height:220px'
  const style = document.createElement('style')
  style.textContent = '.test-bold-reveal { font-weight: 700; }'
  document.body.append(style, host)
  const editor = new Editor(host, {
    hiddenCharacters: 'show-on-selection',
    wordWrap: true,
    wordWrapBreak: 'word',
  })
  const lines = [
    'plain header',
    'a **bold text** tail',
    'b **second span** end',
    'x **שלום** y',
  ].concat(
    Array.from({ length: 30 }, (_, index) => `filler line ${index}`),
    ['z **offscreen bold** end'],
  )
  const text = lines.join('\n')
  const lineStart = (rowIndex: number) =>
    lines.slice(0, rowIndex).reduce((sum, line) => sum + line.length + 1, 0)
  const row1 = lineStart(1)
  const row2 = lineStart(2)
  const row3 = lineStart(3)
  const rowLast = lineStart(lines.length - 1)
  const boldSpecs = (start: number, id: string, innerLen: number): InlineReplacementSpec[] => [
    { id: `${id}-open`, startIndex: start, endIndex: start + 2, text: '', groupId: id },
    {
      id: `${id}-close`,
      startIndex: start + 2 + innerLen,
      endIndex: start + 4 + innerLen,
      text: '',
      groupId: id,
    },
    {
      id: `${id}-style`,
      startIndex: start + 2,
      endIndex: start + 2 + innerLen,
      text: '',
      passthrough: true,
      className: 'test-bold-reveal',
      wrap: 'text',
      reveal: 'never',
    },
  ]
  const rowEl = (index: number) =>
    host.querySelector<HTMLElement>(`[data-editor-virtual-row="${index}"]`)!
  const caretEl = () => host.querySelector<HTMLElement>('.editor-virtualized-caret')!
  const view = Reflect.get(editor, 'view') as {
    setSelections(
      selections: readonly { readonly anchorOffset: number; readonly headOffset: number }[],
    ): void
    clearSelection(): void
  }
  try {
    editor.setText(text)
    editor.add(
      inlineReplacements(
        () =>
          boldSpecs(row1 + 2, 'b1', 'bold text'.length).concat(
            boldSpecs(row2 + 2, 'b2', 'second span'.length),
            boldSpecs(row3 + 2, 'b3', 'שלום'.length),
            boldSpecs(rowLast + 2, 'b4', 'offscreen bold'.length),
          ),
        { trigger: 'edit' },
      ),
    )
    editor.setSelection(0, 0, { reveal: false })
    editor.focus()
    await expect.poll(() => rowTextContent(rowEl(1))).toBe('a bold text tail')
    expect(rowEl(0).classList.contains('editor-virtualized-cursor-line-row')).toBe(true)

    // Backwards selection into row 1 reveals markers and aligns caret, selection rect, and space dot.
    editor.setSelection(row1 + 13, row1 + 4, { reveal: false })
    await expect.poll(() => rowTextContent(rowEl(1))).toBe('a **bold text** tail')
    const revealedRow1 = rowEl(1)
    expect(rowEl(0).classList.contains('editor-virtualized-cursor-line-row')).toBe(false)
    expect(revealedRow1.classList.contains('editor-virtualized-cursor-line-row')).toBe(false)
    const headRect = domTextRect(revealedRow1, 4, 4)
    expect(Math.abs(caretEl().getBoundingClientRect().left - headRect.left)).toBeLessThanOrEqual(2)
    const selectionRect = revealedRow1
      .querySelector<HTMLElement>('.editor-virtualized-selection-range')!
      .getBoundingClientRect()
    const expectedRangeRect = domTextRect(revealedRow1, 4, 13)
    expect(Math.abs(selectionRect.left - expectedRangeRect.left)).toBeLessThanOrEqual(2)
    expect(Math.abs(selectionRect.right - expectedRangeRect.right)).toBeLessThanOrEqual(2)
    const spaceMarker = revealedRow1.querySelector<HTMLElement>(
      '.editor-virtualized-hidden-character-marker[data-editor-hidden-character="space"]',
    )!
    expect(spaceMarker).not.toBeNull()
    const spaceRect = domTextRect(revealedRow1, 8, 9)
    expect(Math.abs(spaceMarker.getBoundingClientRect().left - spaceRect.left)).toBeLessThanOrEqual(
      2,
    )

    // Multi-caret across two revealed rows paints both carets on post-reveal DOM.
    view.setSelections([
      { anchorOffset: row1 + 6, headOffset: row1 + 6 },
      { anchorOffset: row2 + 4, headOffset: row2 + 10 },
    ])
    await expect.poll(() => rowTextContent(rowEl(2))).toBe('b **second span** end')
    const secondaryCaret = host.querySelector<HTMLElement>('.editor-virtualized-caret-secondary')!
    expect(secondaryCaret.hidden).toBe(false)
    const primaryExpected = domTextRect(rowEl(1), 6, 6)
    const secondaryExpected = domTextRect(rowEl(2), 10, 10)
    expect(
      Math.abs(caretEl().getBoundingClientRect().left - primaryExpected.left),
    ).toBeLessThanOrEqual(2)
    expect(
      Math.abs(secondaryCaret.getBoundingClientRect().left - secondaryExpected.left),
    ).toBeLessThanOrEqual(2)

    // BiDi row reveal keeps caret aligned on revealed Hebrew span and updates cursor-line class.
    editor.setSelection(row3 + 6, row3 + 6, { reveal: false })
    await expect.poll(() => rowTextContent(rowEl(3))).toBe('x **שלום** y')
    expect(rowEl(3).classList.contains('editor-virtualized-cursor-line-row')).toBe(true)
    expect(rowTextContent(rowEl(1))).toBe('a bold text tail')
    expect(caretEl().hidden).toBe(false)
    const bidiRowBounds = rowEl(3).getBoundingClientRect()
    const bidiCaretBounds = caretEl().getBoundingClientRect()
    expect(bidiCaretBounds.top).toBeGreaterThanOrEqual(bidiRowBounds.top - 2)
    expect(bidiCaretBounds.bottom).toBeLessThanOrEqual(bidiRowBounds.bottom + 2)

    // Clearing selection collapses reveal back, hides carets, and clears cursor-line + selection rects.
    view.clearSelection()
    await expect.poll(() => rowTextContent(rowEl(3))).toBe('x שלום y')
    expect(caretEl().hidden).toBe(true)
    expect(secondaryCaret.hidden).toBe(true)
    expect(rowEl(3).classList.contains('editor-virtualized-cursor-line-row')).toBe(false)
    expect(host.querySelector('.editor-virtualized-selection-range')).toBeNull()

    // Scroll + reveal ordering: moving to an offscreen styled row scrolls it in and paints revealed caret.
    editor.setSelection(rowLast + 6, rowLast + 6, { reveal: true })
    await expect
      .poll(() => rowTextContent(rowEl(lines.length - 1)))
      .toBe('z **offscreen bold** end')
    expect(editor.getScrollPosition().top).toBeGreaterThan(0)
    const offscreenExpected = domTextRect(rowEl(lines.length - 1), 6, 6)
    expect(
      Math.abs(caretEl().getBoundingClientRect().left - offscreenExpected.left),
    ).toBeLessThanOrEqual(2)
  } finally {
    editor.dispose()
    host.remove()
    style.remove()
  }
})
