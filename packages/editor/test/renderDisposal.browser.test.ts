import { afterEach, expect, it, vi, type Mock } from 'vitest'
import '../src/style.css'
import { Editor } from '../src/editor/Editor'
import type { DocumentPaintCapture } from '../src/paint/documentPaint'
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
  const replacementText = Array.from({ length: 150 }, (_, index) => `new-${index}`).join('\n')
  let replaced = false
  const { staged, released, capture } = await mountStagingGutterEditor({
    initialText: Array.from({ length: 150 }, (_, index) => `old-${index}`).join('\n'),
    onCaptureUpdate: (editor, bufferRow) => {
      if (replaced || bufferRow !== 0) return
      replaced = true
      editor.setText(replacementText)
    },
  })

  const saved = capture()

  expect(replaced).toBe(true)
  expect(saved).toMatchObject({ status: 'unsupported', reason: 'document-not-ready' })
  expect(staged.size).toBeGreaterThan(0)
  expect(released.mock.calls.map(([cell]) => cell)).toEqual(Array.from(staged))
})

it('refuses document paint capture cleanly when a gutter callback shrinks 150 rows to one row', async () => {
  let shrank = false
  const { staged, released, capture } = await mountStagingGutterEditor({
    initialText: Array.from({ length: 150 }, (_, index) => `row-${index}`).join('\n'),
    onCaptureUpdate: (editor, bufferRow) => {
      if (shrank || bufferRow !== 0) return
      shrank = true
      editor.setText('one row')
    },
  })

  const saved = capture()

  expect(shrank).toBe(true)
  expect(saved).toMatchObject({ status: 'unsupported', reason: 'document-not-ready' })
  expect(staged.size).toBe(1)
  expect(released.mock.calls.map(([cell]) => cell)).toEqual(Array.from(staged))
})

it('refuses document paint capture when a staged gutter disposeCell mutates tabSize, text, lineHeight, or theme', async () => {
  const replacementText = Array.from({ length: 150 }, (_, index) => `\talt-${index}`).join('\n')
  const mutations = {
    tabSize: (editor: Editor) => editor.setTabSize(12),
    text: (editor: Editor) => editor.setText(replacementText),
    lineHeight: (editor: Editor) => editor.setLineHeight(40),
    theme: (editor: Editor) => editor.setTheme({ foregroundColor: '#ff0000' }),
  }
  for (const mutate of Object.values(mutations)) {
    let mutated = false
    const { staged, released, capture } = await mountStagingGutterEditor({
      initialText: Array.from({ length: 150 }, (_, index) => `\trow-${index}`).join('\n'),
      editorOptions: { tabSize: 4, theme: { foregroundColor: '#123456' } },
      onStagedDispose: (editor) => {
        if (mutated) return
        mutated = true
        mutate(editor)
      },
    })

    const saved = capture()

    expect(mutated).toBe(true)
    expect(saved).toMatchObject({ status: 'unsupported', reason: 'document-not-ready' })
    expect(staged.size).toBe(64)
    expect(released).toHaveBeenCalledTimes(staged.size)
    expect(new Set(released.mock.calls.map(([cell]) => cell))).toEqual(staged)
  }
})

type StagingGutterEditor = {
  readonly staged: Set<HTMLElement>
  readonly released: Mock<(cell: HTMLElement) => void>
  /** Takes a document paint capture while the gutter records every cell it creates as staged. */
  capture(): DocumentPaintCapture
}

/**
 * Mounts a content-height editor with a line gutter that tracks the cells a paint capture stages
 * and which of them it releases, then waits until rows have painted.
 */
async function mountStagingGutterEditor(options: {
  readonly initialText: string
  /** The editor settings a staged disposal may change; height, row height and plugins are fixed. */
  readonly editorOptions?: Pick<
    NonNullable<ConstructorParameters<typeof Editor>[1]>,
    'tabSize' | 'theme'
  >
  /** Runs for each row the gutter updates while a capture is staging cells. */
  readonly onCaptureUpdate?: (editor: Editor, bufferRow: number) => void
  /** Runs after each staged cell the capture releases. */
  readonly onStagedDispose?: (editor: Editor) => void
}): Promise<StagingGutterEditor> {
  const host = document.createElement('div')
  host.style.cssText = 'width:400px;height:100px;overflow:clip'
  document.body.append(host)
  const staged = new Set<HTMLElement>()
  const released = vi.fn<(cell: HTMLElement) => void>()
  let capturing = false
  let editor: Editor
  editor = new Editor(host, {
    ...options.editorOptions,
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
              if (capturing) options.onCaptureUpdate?.(editor, state.bufferRow)
            },
            disposeCell: (cell) => {
              if (!staged.has(cell)) return
              released(cell)
              options.onStagedDispose?.(editor)
            },
          }),
      },
    ],
  })
  releases.push(() => {
    editor.dispose()
    host.remove()
  })
  editor.setText(options.initialText)
  await expect
    .poll(() => host.querySelectorAll('[data-editor-virtual-row]').length)
    .toBeGreaterThan(0)
  await frames()

  return {
    staged,
    released,
    capture: () => {
      capturing = true
      const saved = editor.captureSnapshot({ scope: 'document' })
      capturing = false
      return saved
    },
  }
}
