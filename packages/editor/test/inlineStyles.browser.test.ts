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
          textSnapshot.readRange(0, 9) === '**@file**'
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
    '.test-inline-style { font: 700 18px serif; padding: 0 13px; background: #bcf }\n' +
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
    const mouse = {
      bubbles: true,
      button: 0,
      clientX: point.left,
      clientY: point.top + point.height / 2,
    }
    first.dispatchEvent(new MouseEvent('mousedown', mouse))
    first.dispatchEvent(new MouseEvent('mouseup', mouse))
    await expect.poll(() => editor.getSelections()[0]?.headOffset).toBe(6)
    await expect
      .poll(() => host.querySelector('[data-editor-virtual-row="0"]')?.textContent)
      .toMatch(/^\*\*/)
    expect(getComputedStyle(boxes()[0]!).fontWeight).toBe('700')
  } finally {
    editor.dispose()
    host.remove()
    style.remove()
  }
})
