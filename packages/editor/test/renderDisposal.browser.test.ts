import { afterEach, expect, it, vi } from 'vitest'
import '../src/style.css'
import { Editor } from '../src/editor/Editor'
import { createPaintSnapshotPlugin } from '../src/paintSnapshotPlugin'

const releases: (() => void)[] = []

afterEach(() => {
  for (const release of releases.splice(0)) release()
  vi.restoreAllMocks()
})

async function frames(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

it.each(['content-height', 'gutter-width', 'gutter-create', 'gutter-update'])(
  'disposes the browser Editor from %s without resuming paint',
  async (site) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:400px;height:200px;display:flex'
    document.body.appendChild(host)
    let editor: Editor
    let armed = false
    let entries = 0
    const updates = vi.fn()
    const disposed = vi.fn()
    const cells: HTMLElement[] = []
    const cleanup = new Map<HTMLElement, number>()
    const disposeAt = (current: string) => {
      if (!armed || current !== site) return
      armed = false
      entries += 1
      editor.dispose()
    }
    editor = new Editor(host, {
      plugins: [
        {
          activate(context) {
            const view = context.registerViewContribution({
              createContribution: () => ({
                inputs: ['viewport'],
                update: updates,
                dispose: disposed,
              }),
            })
            const gutter = context.registerGutterContribution({
              id: 'lifecycle',
              width: () => {
                disposeAt('gutter-width')
                return 20
              },
              createCell: (document) => {
                disposeAt('gutter-create')
                const cell = document.createElement('div')
                cells.push(cell)
                return cell
              },
              updateCell: () => disposeAt('gutter-update'),
              disposeCell: (cell) => cleanup.set(cell, (cleanup.get(cell) ?? 0) + 1),
            })
            return [view, gutter]
          },
        },
      ],
    })
    releases.push(() => {
      editor.dispose()
      host.remove()
    })
    editor.setText('old0\nold1')
    await frames()
    expect(host.querySelectorAll('[data-editor-virtual-row]').length).toBeGreaterThan(0)
    expect(editor.getContentHeight()).toBeGreaterThan(0)
    updates.mockClear()
    const errors = vi.spyOn(console, 'error')
    editor.onDidChangeContentHeight(() => disposeAt('content-height'))
    armed = true

    editor.setContent('new0\nnew1\nnew2\nnew3\nnew4\nnew5\nnew6\nnew7')
    await frames()

    expect(entries).toBe(1)
    expect(errors).not.toHaveBeenCalled()
    expect(host.querySelector('[data-editor-virtual-row]')).toBeNull()
    expect(host.querySelector('.editor-virtualized')).toBeNull()
    expect(updates).not.toHaveBeenCalled()
    expect(disposed).toHaveBeenCalledOnce()
    expect(cells.every((cell) => cleanup.get(cell) === 1)).toBe(true)
  },
)

it.each(['throw', 'dispose'] as const)(
  'releases staged document-paint cells when a gutter update can %s',
  async (failure) => {
    const host = document.createElement('div')
    host.style.cssText = 'width:400px;height:100px;overflow:clip'
    document.body.append(host)
    const staged = new Set<HTMLElement>()
    const released = vi.fn()
    let arming = false
    let editor: Editor
    editor = new Editor(host, {
      height: 'content',
      lineHeight: 20,
      plugins: [
        createPaintSnapshotPlugin(),
        {
          activate: (context) =>
            context.registerGutterContribution({
              id: 'line-gutter',
              width: () => 25,
              snapshotRenderer: { key: 'test', capture: () => '', restore: () => true },
              createCell(document) {
                const cell = document.createElement('div')
                if (arming) staged.add(cell)
                return cell
              },
              updateCell() {
                if (!arming) return
                if (failure === 'throw') throw new Error('staged cell update failed')
                editor.dispose()
              },
              disposeCell: (cell) => {
                if (staged.has(cell)) released(cell)
              },
            }),
        },
      ],
    })
    releases.push(() => {
      editor.dispose()
      host.remove()
    })
    editor.setText('row\n'.repeat(148) + 'tail')
    await expect
      .poll(() => host.querySelectorAll('[data-editor-virtual-row]').length)
      .toBeGreaterThan(0)
    arming = true
    if (failure === 'throw')
      expect(() => editor.captureSnapshot({ scope: 'document' })).toThrow(
        'staged cell update failed',
      )
    else
      expect(editor.captureSnapshot({ scope: 'document' })).toMatchObject({
        status: 'unsupported',
        reason: 'document-not-ready',
      })
    expect(staged.size).toBeGreaterThan(0)
    expect(released.mock.calls.map(([cell]) => cell)).toEqual(Array.from(staged))
    expect(host.querySelectorAll('.editor-virtualized-extent')).toHaveLength(
      failure === 'throw' ? 1 : 0,
    )
  },
)

it('isolates captured selection state when a gutter callback moves the live caret during document paint', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:400px;height:100px;overflow:clip'
  document.body.append(host)
  const text = 'row\n'.repeat(149) + 'tail'
  const row100Offset = 100 * 4
  let capturing = false
  let moved = false
  const capturedActiveRows: number[] = []
  let editor: Editor
  editor = new Editor(host, {
    height: 'content',
    lineHeight: 20,
    plugins: [
      createPaintSnapshotPlugin(),
      {
        activate: (context) =>
          context.registerGutterContribution({
            id: 'line-gutter',
            width: () => 25,
            snapshotRenderer: { key: 'test', capture: () => '', restore: () => true },
            createCell: (doc) => doc.createElement('div'),
            updateCell: (cell, state) => {
              cell.style.counterSet = `editor-line ${state.bufferRow + 1}`
              if (!capturing) return
              if (state.cursorLine) capturedActiveRows.push(state.bufferRow)
              if (!moved && state.bufferRow === 0) {
                moved = true
                editor.setSelection(row100Offset)
              }
            },
          }),
      },
    ],
  })
  releases.push(() => {
    editor.dispose()
    host.remove()
  })
  editor.setText(text)
  editor.setSelection(0)
  await expect
    .poll(() => host.querySelectorAll('[data-editor-virtual-row]').length)
    .toBeGreaterThan(0)
  await frames()
  capturing = true
  const saved = editor.captureSnapshot({ scope: 'document' })
  capturing = false

  expect(saved.status, JSON.stringify(saved)).toBe('ready')
  expect(moved).toBe(true)
  expect(capturedActiveRows).toEqual([0])
  expect(editor.getSelections()[0]?.headOffset).toBe(row100Offset)
})

it('refuses document paint capture when a gutter callback replaces text mid-capture', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:400px;height:100px;overflow:clip'
  document.body.append(host)
  const initialText = Array.from({ length: 150 }, (_, index) => `old-${index}`).join('\n')
  const replacementText = Array.from({ length: 150 }, (_, index) => `new-${index}`).join('\n')
  const staged = new Set<HTMLElement>()
  const released = vi.fn()
  let capturing = false
  let replaced = false
  let editor: Editor
  editor = new Editor(host, {
    height: 'content',
    lineHeight: 20,
    plugins: [
      createPaintSnapshotPlugin(),
      {
        activate: (context) =>
          context.registerGutterContribution({
            id: 'line-gutter',
            width: () => 25,
            snapshotRenderer: { key: 'test', capture: () => '', restore: () => true },
            createCell(doc) {
              const cell = doc.createElement('div')
              if (capturing) staged.add(cell)
              return cell
            },
            updateCell: (cell, state) => {
              cell.style.counterSet = `editor-line ${state.bufferRow + 1}`
              if (!capturing || replaced || state.bufferRow !== 0) return
              replaced = true
              editor.setText(replacementText)
            },
            disposeCell: (cell) => {
              if (staged.has(cell)) released(cell)
            },
          }),
      },
    ],
  })
  releases.push(() => {
    editor.dispose()
    host.remove()
  })
  editor.setText(initialText)
  await expect
    .poll(() => host.querySelectorAll('[data-editor-virtual-row]').length)
    .toBeGreaterThan(0)
  await frames()
  capturing = true
  const saved = editor.captureSnapshot({ scope: 'document' })
  capturing = false

  expect(replaced).toBe(true)
  expect(saved).toMatchObject({ status: 'unsupported', reason: 'document-not-ready' })
  expect(staged.size).toBeGreaterThan(0)
  expect(released.mock.calls.map(([cell]) => cell)).toEqual(Array.from(staged))
})

it('refuses document paint capture cleanly when a gutter callback shrinks 150 rows to one row', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:400px;height:100px;overflow:clip'
  document.body.append(host)
  const initialText = Array.from({ length: 150 }, (_, index) => `row-${index}`).join('\n')
  const staged = new Set<HTMLElement>()
  const released = vi.fn()
  let capturing = false
  let shrank = false
  let editor: Editor
  editor = new Editor(host, {
    height: 'content',
    lineHeight: 20,
    plugins: [
      createPaintSnapshotPlugin(),
      {
        activate: (context) =>
          context.registerGutterContribution({
            id: 'line-gutter',
            width: () => 25,
            snapshotRenderer: { key: 'test', capture: () => '', restore: () => true },
            createCell(doc) {
              const cell = doc.createElement('div')
              if (capturing) staged.add(cell)
              return cell
            },
            updateCell: (cell, state) => {
              cell.style.counterSet = `editor-line ${state.bufferRow + 1}`
              if (!capturing || shrank || state.bufferRow !== 0) return
              shrank = true
              editor.setText('one row')
            },
            disposeCell: (cell) => {
              if (staged.has(cell)) released(cell)
            },
          }),
      },
    ],
  })
  releases.push(() => {
    editor.dispose()
    host.remove()
  })
  editor.setText(initialText)
  await expect
    .poll(() => host.querySelectorAll('[data-editor-virtual-row]').length)
    .toBeGreaterThan(0)
  await frames()
  capturing = true
  const saved = editor.captureSnapshot({ scope: 'document' })
  capturing = false

  expect(shrank).toBe(true)
  expect(saved).toMatchObject({ status: 'unsupported', reason: 'document-not-ready' })
  expect(staged.size).toBe(1)
  expect(released.mock.calls.map(([cell]) => cell)).toEqual(Array.from(staged))
})

it('refuses document paint capture when a staged gutter disposeCell mutates tabSize, text, lineHeight, or theme', async () => {
  for (const mode of ['tabSize', 'text', 'lineHeight', 'theme'] as const) {
    const host = document.createElement('div')
    host.style.cssText = 'width:400px;height:100px;overflow:clip'
    document.body.append(host)
    const initialText = Array.from({ length: 150 }, (_, index) => `\trow-${index}`).join('\n')
    const replacementText = Array.from({ length: 150 }, (_, index) => `\talt-${index}`).join('\n')
    const staged = new Set<HTMLElement>()
    const released = vi.fn()
    let capturing = false
    let mutated = false
    let editor: Editor
    editor = new Editor(host, {
      height: 'content',
      lineHeight: 20,
      tabSize: 4,
      theme: { foregroundColor: '#123456' },
      plugins: [
        createPaintSnapshotPlugin(),
        {
          activate: (context) =>
            context.registerGutterContribution({
              id: 'line-gutter',
              width: () => 25,
              snapshotRenderer: { key: 'test', capture: () => '', restore: () => true },
              createCell(doc) {
                const cell = doc.createElement('div')
                if (capturing) staged.add(cell)
                return cell
              },
              updateCell: (cell, state) => {
                cell.style.counterSet = `editor-line ${state.bufferRow + 1}`
              },
              disposeCell: (cell) => {
                if (!staged.has(cell)) return
                released(cell)
                if (mutated) return
                mutated = true
                if (mode === 'tabSize') editor.setTabSize(12)
                else if (mode === 'text') editor.setText(replacementText)
                else if (mode === 'lineHeight') editor.setLineHeight(40)
                else editor.setTheme({ foregroundColor: '#ff0000' })
              },
            }),
        },
      ],
    })
    releases.push(() => {
      editor.dispose()
      host.remove()
    })
    editor.setText(initialText)
    await expect
      .poll(() => host.querySelectorAll('[data-editor-virtual-row]').length)
      .toBeGreaterThan(0)
    await frames()
    capturing = true
    const saved = editor.captureSnapshot({ scope: 'document' })
    capturing = false

    expect(mutated).toBe(true)
    expect(saved).toMatchObject({ status: 'unsupported', reason: 'document-not-ready' })
    expect(staged.size).toBe(64)
    expect(released).toHaveBeenCalledTimes(staged.size)
    expect(new Set(released.mock.calls.map(([cell]) => cell))).toEqual(staged)
  }
})
