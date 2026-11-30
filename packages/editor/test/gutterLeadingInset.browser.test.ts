import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { Editor } from '@singapore-editor/dom'
import {
  createDiffEditorOptions,
  createDiffPlugin,
  diffRowAtEvent,
  type DiffRowHit,
} from '../../diff/dist/editor.js'
import {
  createDiffRegionStore,
  createTextDiff,
  joinRenderLines,
  type DiffFile,
  type DiffRegionStore,
} from '../../diff/dist/index.js'
import { createFoldGutterPlugin, createLineGutterPlugin } from '../../gutters/dist/index.js'
import '../src/style.css'
import '../../gutters/src/style.css'

// A phone-width pane pinned to the page's left edge, the case the inset exists for.
const PANE = 'display:flex;position:fixed;left:0;top:0;width:390px;height:320px'
const INSET = 12

const mounted: { editor: Editor; host: HTMLElement }[] = []

afterEach(() => {
  for (const { editor, host } of mounted.splice(0)) {
    editor.dispose()
    host.remove()
  }
})

describe('gutter leading inset', () => {
  it('starts the lanes after the inset and the text after the lanes', () => {
    const { host } = mountCodeEditor(INSET)
    const scroller = rect(host, '.editor-virtualized')
    const gutterRow = rect(host, '.editor-virtualized-gutter-row:not([hidden])')
    const firstCell = rect(host, '[data-editor-gutter-contribution="line-gutter"]')
    const textRow = rect(host, '.editor-virtualized-row')

    expect(gutterRow.left).toBe(scroller.left)
    expect(firstCell.left).toBe(scroller.left + INSET)
    expect(textRow.left).toBe(gutterRow.right)
  })

  it('leaves the lanes where they were at zero', () => {
    const flush = mountCodeEditor(0)
    const plain = mountCodeEditor(undefined)

    expect(laneLefts(flush.host)).toEqual(laneLefts(plain.host))
    expect(rect(flush.host, '.editor-virtualized-row').left).toBe(
      rect(plain.host, '.editor-virtualized-row').left,
    )
  })

  it('keeps three-digit line numbers whole beside the inset', async () => {
    const { editor, host } = mountCodeEditor(INSET)
    editor.setScrollPosition({ top: 100_000 })
    const numbers = () =>
      [
        ...host.querySelectorAll<HTMLElement>('.editor-virtualized-line-number:not([hidden])'),
      ].filter((number) => /^editor-line 1\d\d$/.test(getComputedStyle(number).counterSet))

    await expect.poll(() => numbers().length).toBeGreaterThan(0)
    for (const number of numbers()) {
      expect(number.scrollWidth).toBeLessThanOrEqual(number.clientWidth)
      const cell = number.closest<HTMLElement>('.editor-virtualized-gutter-cell')!
      const row = cell.closest<HTMLElement>('.editor-virtualized-gutter-row')!
      expectLanesInsideGutter(host, row)
      const numberBounds = number.getBoundingClientRect()
      const cellBounds = cell.getBoundingClientRect()
      expect(numberBounds.left).toBeGreaterThanOrEqual(cellBounds.left)
      expect(numberBounds.right).toBeLessThanOrEqual(cellBounds.right)
    }
  })

  it('carries the cursor-line band over the inset when every lane is highlighted', () => {
    const { editor, host } = mountCodeEditor(INSET, { gutterBackground: true })
    editor.setSelection(0, 0)
    const band = host.querySelector<HTMLElement>('.editor-virtualized-cursor-line-gutter-band')
    if (!band) throw new TypeError('Expected the cursor row to carry the gutter band')
    const inset = getComputedStyle(band, '::before')
    const lane = host.querySelector<HTMLElement>('.editor-virtualized-cursor-line-gutter')!

    expect(inset.width).toBe(`${INSET}px`)
    expect(inset.backgroundColor).toBe(getComputedStyle(lane).backgroundColor)
  })
})

describe('diff tint with a gutter leading inset', () => {
  it('keeps split rows and their source mappings aligned after a separator click', async () => {
    const regions = createDiffRegionStore()
    const file = createTextDiff({
      contextLines: 0,
      oldFile: { path: 'note.txt', text: 'alpha\nbeta\nbefore\n' },
      newFile: { path: 'note.txt', text: 'alpha\nbeta\nafter\n' },
    })
    const left = mountDocumentDiff(INSET, { side: 'old', regions })
    const right = mountDocumentDiff(INSET, { side: 'new', regions })
    right.host.style.left = '400px'
    left.plugin.setFile(file)
    right.plugin.setFile(file)

    const separator = left.host.querySelector<HTMLElement>('.editor-diff-row-hunk')
    if (!separator) throw new Error('Expected a visible collapsed region')
    await userEvent.click(separator)
    expect(left.editor.materializeFullText()).toContain('alpha\nbeta\nbefore')
    expect(right.editor.materializeFullText()).toContain('alpha\nbeta\nafter')

    const deletion = rowPair(left.host, 'deletion').text
    const addition = rowPair(right.host, 'addition').text
    expect(deletion.getBoundingClientRect().top).toBe(addition.getBoundingClientRect().top)
    const oldHit = await clickDiffRow(deletion)
    const newHit = await clickDiffRow(addition)
    expect(oldHit?.side).toBe('old')
    expect(newHit?.side).toBe('new')
    expect(oldHit?.rowIndex).toBe(newHit?.rowIndex)
    expect(oldHit && oldHit.rows[oldHit.rowIndex]?.oldLineNumber).toBe(3)
    expect(newHit && newHit.rows[newHit.rowIndex]?.newLineNumber).toBe(3)
  })

  it('tints a changed row from the pane edge to its text', () => {
    const { host } = mountDiff(INSET)
    const scroller = rect(host, '.editor-virtualized')
    const addition = rowPair(host, 'addition')
    const tint = getComputedStyle(addition.gutter).backgroundColor

    expect(tint).not.toBe('rgba(0, 0, 0, 0)')
    expect(addition.gutter.getBoundingClientRect().left).toBe(scroller.left)
    expect(addition.gutter.getBoundingClientRect().right).toBe(
      addition.text.getBoundingClientRect().left,
    )
    expect(getComputedStyle(addition.text).backgroundColor).toBe(tint)
    // The cell adds no second coat over the row's tint.
    expect(getComputedStyle(addition.cell).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(addition.cell.getBoundingClientRect().left).toBe(scroller.left + INSET)
  })

  it('keeps three-digit diff numbers whole beside the inset', () => {
    const { host } = mountDiff(INSET)
    const lanes = [
      ...host.querySelectorAll<HTMLElement>(
        '.editor-diff-gutter:not([hidden]) .editor-diff-gutter-lane-new',
      ),
    ].filter((lane) => /^\d{3}$/.test(lane.textContent ?? ''))

    expect(lanes.length).toBeGreaterThan(0)
    for (const lane of lanes) {
      expect(lane.scrollWidth).toBeLessThanOrEqual(lane.clientWidth)
      const row = lane.closest<HTMLElement>('.editor-virtualized-gutter-row')!
      expectLanesInsideGutter(host, row)
      expectDiffLanesInsideGutter(host, row)
    }
  })

  it('paints the same gutter at zero as with no inset', () => {
    const flush = mountDiff(0)
    const plain = mountDiff(undefined)
    const flushRow = rowPair(flush.host, 'addition')
    const plainRow = rowPair(plain.host, 'addition')

    expect(flushRow.cell.getBoundingClientRect().width).toBe(
      plainRow.cell.getBoundingClientRect().width,
    )
    expect(flushRow.gutter.getBoundingClientRect().width).toBe(
      flushRow.cell.getBoundingClientRect().width,
    )
    expect(getComputedStyle(flushRow.gutter).backgroundColor).toBe(
      getComputedStyle(plainRow.gutter).backgroundColor,
    )
  })
})

it.each([20, 2_000])('synchronizes split diff rows with a %spx line height', async (lineHeight) => {
  const lines = 9_000
  const text = 'same\n'.repeat(lines - 1)
  const file = createTextDiff({
    contextLines: lines,
    oldFile: { path: 'file.txt', text: `${text}before` },
    newFile: { path: 'file.txt', text: `${text}after` },
  })
  const regions = createDiffRegionStore()
  const left = mountSplitPane('old', file, regions, lineHeight)
  const right = mountSplitPane('new', file, regions, lineHeight)
  const leftScroll = left.editor.onDidScroll(({ top }) => right.editor.setScrollPosition({ top }))
  const rightScroll = right.editor.onDidScroll(({ top }) => left.editor.setScrollPosition({ top }))
  try {
    const row = 4_000
    const top = row * lineHeight + 4.25
    left.editor.setScrollPosition({ top })
    await expect.poll(() => right.editor.getScrollPosition().top).toBe(top)
    const selector = `[data-editor-virtual-row="${row}"]`
    await expect
      .poll(() => [left.host, right.host].every((pane) => pane.querySelector(selector)))
      .toBe(true)
    expect(left.editor.getScrollPosition().top).toBe(top)
    expect(right.editor.getScrollPosition().top).toBe(top)
    const leftY = rect(left.host, selector).top - rect(left.host, '.editor').top
    const rightY = rect(right.host, selector).top - rect(right.host, '.editor').top
    expect(Math.abs(leftY - rightY)).toBeLessThanOrEqual(1)
    if (lineHeight === 2_000) expect(left.scroller.scrollTop).not.toBe(right.scroller.scrollTop)

    right.scroller.scrollTo({ top: right.scroller.scrollTop - 400, behavior: 'instant' })
    await expect.poll(() => left.editor.getScrollPosition().top).toBeLessThan(top)
    expect(left.editor.getScrollPosition().top).toBe(right.editor.getScrollPosition().top)
  } finally {
    leftScroll.dispose()
    rightScroll.dispose()
  }
})

function mountSplitPane(
  side: 'old' | 'new',
  file: DiffFile,
  regions: DiffRegionStore,
  lineHeight: number,
) {
  const host = document.createElement('div')
  host.style.cssText =
    side === 'new' ? 'display:flex;position:fixed;left:400px;top:0;width:390px;height:200px' : PANE
  document.body.append(host)
  const plugin = createDiffPlugin({ mode: 'document', side, regions, syntaxHighlight: false })
  const editor = new Editor(host, {
    ...createDiffEditorOptions(),
    lineHeight,
    scrollPastEnd: false,
    plugins: [plugin],
  })
  mounted.push({ editor, host })
  plugin.setFile(file)
  editor.setText(joinRenderLines(plugin.getRows()))
  const scroller = host.querySelector<HTMLElement>('.editor')!
  return { editor, host, scroller }
}

function mountCodeEditor(
  gutterLeadingInset: number | undefined,
  cursorLineHighlight: { readonly gutterBackground?: boolean } = {},
): { editor: Editor; host: HTMLElement } {
  const host = mountHost()
  const editor = new Editor(host, {
    cursorLineHighlight,
    defaultText: Array.from({ length: 140 }, (_, index) => `line ${index + 1}`).join('\n'),
    gutterLeadingInset,
    plugins: [createLineGutterPlugin(), createFoldGutterPlugin()],
  })
  mounted.push({ editor, host })
  return { editor, host }
}

function mountDiff(gutterLeadingInset: number | undefined): { editor: Editor; host: HTMLElement } {
  const { editor, host, plugin } = mountDocumentDiff(gutterLeadingInset)
  const lines = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`)
  const changed = lines.map((line, index) => (index === 109 ? 'line 110 changed' : line))
  plugin.setFile(
    createTextDiff({
      oldFile: { path: 'long.txt', text: `${lines.join('\n')}\n` },
      newFile: { path: 'long.txt', text: `${changed.join('\n')}\n` },
    }),
  )
  return { editor, host }
}

function mountDocumentDiff(
  gutterLeadingInset: number | undefined,
  options: Pick<Parameters<typeof createDiffPlugin>[0], 'side' | 'regions'> = {},
) {
  const host = mountHost()
  const plugin = createDiffPlugin({ mode: 'document', syntaxHighlight: false, ...options })
  const editor = new Editor(host, {
    ...createDiffEditorOptions(),
    gutterLeadingInset,
    plugins: [plugin],
  })
  mounted.push({ editor, host })
  plugin.onDidChangeRows(() => editor.setText(joinRenderLines(plugin.getRows())))
  return { editor, host, plugin }
}

async function clickDiffRow(row: HTMLElement): Promise<DiffRowHit | null> {
  const hit = Promise.withResolvers<DiffRowHit | null>()
  row.addEventListener('click', (event) => hit.resolve(diffRowAtEvent(event)), { once: true })
  await userEvent.click(row)
  return hit.promise
}

function mountHost(): HTMLElement {
  const host = document.createElement('div')
  host.style.cssText = PANE
  document.body.append(host)
  return host
}

function rect(host: HTMLElement, selector: string): DOMRect {
  const element = host.querySelector<HTMLElement>(selector)
  if (!element) throw new TypeError(`No ${selector}`)
  return element.getBoundingClientRect()
}

function laneLefts(host: HTMLElement): number[] {
  const row = host.querySelector<HTMLElement>('.editor-virtualized-gutter-row:not([hidden])')!
  return Array.from(
    row.querySelectorAll<HTMLElement>('.editor-virtualized-gutter-cell'),
    (cell) => cell.getBoundingClientRect().left,
  )
}

function rowPair(
  host: HTMLElement,
  type: 'addition' | 'deletion',
): { gutter: HTMLElement; cell: HTMLElement; text: HTMLElement } {
  const gutter = host.querySelector<HTMLElement>(`.editor-diff-gutter-band-${type}`)
  const index = gutter?.dataset.editorVirtualGutterRow
  const text = host.querySelector<HTMLElement>(`[data-editor-virtual-row="${index}"]`)
  const cell = gutter?.querySelector<HTMLElement>('.editor-diff-gutter')
  if (!gutter || !text || !cell) throw new TypeError(`No mounted ${type} row`)
  return { gutter, cell, text }
}

function expectLanesInsideGutter(host: HTMLElement, row: HTMLElement): void {
  const gutter = row.getBoundingClientRect()
  const text = rect(host, `[data-editor-virtual-row="${row.dataset.editorVirtualGutterRow}"]`)
  const cells = [...row.querySelectorAll<HTMLElement>('.editor-virtualized-gutter-cell')]
  expect(cells.length).toBeGreaterThan(0)
  expect(gutter.right).toBe(text.left)
  expect(cells[0]!.getBoundingClientRect().left).toBe(gutter.left + INSET)
  for (const cell of cells) {
    const bounds = cell.getBoundingClientRect()
    expect(bounds.left).toBeGreaterThanOrEqual(gutter.left + INSET)
    expect(bounds.right).toBeLessThanOrEqual(gutter.right)
    expect(bounds.right).toBeLessThanOrEqual(text.left)
  }
  expect(cells.at(-1)!.getBoundingClientRect().right).toBe(text.left)
}

function expectDiffLanesInsideGutter(host: HTMLElement, row: HTMLElement): void {
  const gutter = row.getBoundingClientRect()
  const text = rect(host, `[data-editor-virtual-row="${row.dataset.editorVirtualGutterRow}"]`)
  const cell = rect(row, '.editor-diff-gutter')
  const lanes = [...row.querySelectorAll<HTMLElement>('.editor-diff-gutter-lane')]
  expect(lanes).toHaveLength(3)
  for (const lane of lanes) {
    const bounds = lane.getBoundingClientRect()
    expect(bounds.left).toBeGreaterThanOrEqual(gutter.left + INSET)
    expect(bounds.left).toBeGreaterThanOrEqual(cell.left)
    expect(bounds.right).toBeLessThanOrEqual(cell.right)
    expect(bounds.right).toBeLessThanOrEqual(gutter.right)
    expect(bounds.right).toBeLessThanOrEqual(text.left)
  }
  expect(lanes.at(-1)!.getBoundingClientRect().right).toBe(text.left)
}
