import { expect, test } from 'vitest'
import { commands } from 'vitest/browser'
import { createDocumentSession } from '@singapore-editor/core'
import { Editor } from '../src/editor/Editor'
import { createInlineMap, type InlineReplacementSpec } from '../src/text/inlineMap'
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
      editor.setInlineReplacementProvider(
        () => [
          mark('open1', 1, 2),
          mark('open2', 2, 4),
          mark('close1', 8, 10),
          mark('close2', 10, 11),
        ],
        { trigger: 'edit' },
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
      editor.setInlineReplacementProvider(
        ({ textSnapshot }) =>
          textSnapshot.length >= 9 && textSnapshot.readRange(0, 9) === '**@file**'
            ? [
                mark('open', 0, 2),
                mark('close', 7, 9),
                { ...mark('chip', 2, 7), text: '@file', atomic: true },
              ]
            : [],
        { trigger: 'edit' },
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
    editor.setInlineReplacementProvider(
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
    editor.setFontSize(26)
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
    editor.setInlineReplacementProvider(() => [mark('open', 0, 2), mark('close', 3, 5)], {
      trigger: 'edit',
    })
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
    editor.setInlineReplacementProvider(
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
      editor.setInlineMap(
        createInlineMap(session.getSnapshot(), [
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
