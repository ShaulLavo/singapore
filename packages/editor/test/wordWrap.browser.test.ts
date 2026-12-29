import { inlineReplacements } from '../src/inlineReplacements'
import { afterEach, expect, test } from 'vitest'

import { Editor } from '../src/editor/Editor'
import '../src/style.css'

const PROSE =
  'The list settles before the cursor reaches it, so nothing jumps while the reader types ' +
  'into a narrow composer that wraps at words the way a text box does.'

const editors: Editor[] = []
const containers: HTMLElement[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  for (const container of containers.splice(0)) container.remove()
})

async function mountWrapped(text: string) {
  const container = document.createElement('div')
  container.style.cssText = 'display:flex;flex-direction:column;width:240px;height:400px'
  document.body.append(container)
  containers.push(container)
  const editor = new Editor(container, { wordWrap: true, wordWrapBreak: 'word' })
  editors.push(editor)
  editor.setText(text)
  await expect.poll(() => renderedRows(container).length).toBeGreaterThan(2)
  return { container, editor }
}

function renderedRows(container: HTMLElement): readonly HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('.editor-virtualized-row')]
    .filter((row) => row.dataset.editorVirtualRow !== undefined && row.style.display !== 'none')
    .toSorted(
      (left, right) =>
        Number(left.dataset.editorVirtualRow) - Number(right.dataset.editorVirtualRow),
    )
}

test('ends every wrapped row on a word boundary', async () => {
  const { container } = await mountWrapped(PROSE)

  const texts = renderedRows(container).map((row) => row.textContent ?? '')
  expect(texts.join('')).toBe(PROSE)
  for (const text of texts.slice(0, -1)) expect(text).toMatch(/ $/)
})

test('keeps every wrapped row inside the viewport, spaces aside', async () => {
  const { container } = await mountWrapped(PROSE)
  const scroller = container.querySelector<HTMLElement>('.editor-virtualized')!

  const right = scroller.getBoundingClientRect().right
  for (const row of renderedRows(container)) {
    const range = document.createRange()
    range.selectNodeContents(row)
    const text = row.textContent ?? ''
    const trimmed = text.trimEnd().length
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0)
    expect(trimmed).toBeGreaterThan(0)
    expect(Math.max(...rects.map((rect) => rect.right)) - right).toBeLessThan(
      (text.length - trimmed + 1) * 10,
    )
  }
})

test('keeps a chip on one row', async () => {
  const text = 'see the @src/components/file-with-a-long-name.ts here and more words after it'
  const { container, editor } = await mountWrapped(text)
  const start = text.indexOf('@')
  const end = text.indexOf(' here')
  editor.add(
    inlineReplacements(
      () => [
        {
          id: 'chip',
          startIndex: start,
          endIndex: end,
          text: '[file-with-a-long-name.ts]',
          atomic: true,
          reveal: 'never',
          render: (element) => {
            element.textContent = 'file-with-a-long-name.ts'
          },
        },
      ],
      { trigger: 'edit' },
    ),
  )

  await expect.poll(() => container.querySelectorAll('[data-editor-inline-widget]').length).toBe(1)
  const chip = container.querySelector<HTMLElement>('[data-editor-inline-widget]')!
  const rects = chip.getClientRects()
  expect(rects).toHaveLength(1)
})

test('a width change keeps focus on a link whose text still fits the same row', async () => {
  const text = 'See docs\n' + PROSE
  const { container, editor } = await mountWrapped(text)
  editor.add(
    inlineReplacements(
      () => [
        {
          id: 'docs',
          startIndex: 4,
          endIndex: 8,
          text: 'docs',
          wrap: 'text',
          reveal: 'never',
          render(element, label) {
            const link = element.ownerDocument.createElement('a')
            link.href = '#docs'
            link.textContent = label
            element.append(link)
          },
        },
      ],
      { trigger: 'edit' },
    ),
  )
  await expect.poll(() => container.querySelector('a')?.textContent).toBe('docs')
  const link = container.querySelector('a')!
  link.focus()
  expect(document.activeElement).toBe(link)
  const rows = renderedRows(container).length
  container.style.width = '420px'
  await expect.poll(() => renderedRows(container).length).toBeLessThan(rows)
  expect(container.querySelector('a')).toBe(link)
  expect(document.activeElement).toBe(link)
})

test('a width change releases fragments that no longer belong to a row', async () => {
  const { container, editor } = await mountWrapped(PROSE)
  const live = new Set<HTMLElement>()
  editor.add(
    inlineReplacements(
      () => [
        {
          id: 'prose',
          startIndex: 0,
          endIndex: PROSE.length,
          text: PROSE,
          wrap: 'text',
          reveal: 'never',
          render(element, label) {
            element.textContent = label
            live.add(element)
            return { dispose: () => live.delete(element) }
          },
        },
      ],
      { trigger: 'edit' },
    ),
  )
  await expect.poll(() => live.size).toBeGreaterThan(2)
  const initial = renderedRows(container).length
  container.style.width = '420px'
  await expect.poll(() => renderedRows(container).length).toBeLessThan(initial)
  const visible = renderedRows(container).map((row) =>
    row.querySelector<HTMLElement>('[data-editor-inline-widget]'),
  )
  expect(visible.map((part) => part?.textContent).join('')).toBe(PROSE)
  expect(live).toEqual(new Set(visible))
})
