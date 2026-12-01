import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import { createDiffPlugin, type DiffOptions, type DiffProjection } from '../src/editor'
import { createTextDiff } from '../src/model'
import { joinRenderLines, splitTextLines } from '../src/lines'

const cleanup: (() => void)[] = []

afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose()
})

function makeLargeDocument(lineCount: number, prefix = 'const value'): string {
  const lines = Array.from(
    { length: lineCount },
    (_, index) => `${prefix}_${index} = "payload_${String(index).padStart(5, '0')}_abcdefghij"`,
  )
  return `${lines.join('\n')}\n`
}

function mountLive(options: DiffOptions, initialText: string) {
  const host = document.createElement('div')
  host.style.cssText = 'width: 720px; height: 320px'
  document.body.append(host)
  cleanup.push(() => host.remove())
  const diff = createDiffPlugin(options)
  const editor = new Editor(host, { plugins: [diff] })
  cleanup.push(() => editor.dispose())
  editor.setText(initialText)
  return { editor, diff, host }
}

function replaceLine(editor: Editor, lineIndex: number, replacement: string): void {
  const snapshot = editor.getTextSnapshot()
  const range = snapshot.lineRange(lineIndex)
  editor.edit([{ from: range.start, to: range.end, text: replacement }])
}

function expectedDiffFile(original: string, modified: string, path: string) {
  const normalizedOriginal = splitTextLines(original).join('\n')
  return createTextDiff({
    oldFile: { path, text: joinRenderLines([{ text: normalizedOriginal }]) },
    newFile: { path, text: joinRenderLines([{ text: modified }]) },
    contextLines: Math.max(normalizedOriginal.length, modified.length),
  })
}

test('real Worker settles large unified and split live diffs with full parity', async () => {
  const original = makeLargeDocument(400)
  const projections: DiffProjection[] = []
  const { editor, diff } = mountLive(
    {
      source: { kind: 'live', original, path: 'large.ts' },
      mode: 'unified',
      syntaxHighlight: false,
      onProjectionChange: (projection) => projections.push(projection),
    },
    original,
  )

  await diff.whenSettled()
  expect(projections.length).toBeGreaterThanOrEqual(1)
  expect(diff.getProjection()?.file.hunks).toEqual([])

  // Single-line edit in unified mode
  replaceLine(editor, 200, 'const edited_200 = true')
  await diff.whenSettled()

  const unified = diff.getProjection()
  expect(unified).not.toBeNull()
  const modifiedText = editor.getTextSnapshot().materializeFullText()
  const expected = expectedDiffFile(original, modifiedText, 'large.ts')
  expect(unified!.file.hunks).toHaveLength(1)
  expect(unified!.file.oldLines).toEqual(expected.oldLines)
  expect(unified!.file.newLines).toEqual(expected.newLines)
  expect(unified!.modified.text).toBe(modifiedText)
  expect(unified!.modified.rows.some((row) => row.type === 'addition')).toBe(true)
  expect(unified!.modified.rows.some((row) => row.type === 'deletion')).toBe(true)

  const editedStart = editor.getTextSnapshot().lineStart(200)
  expect(unified!.modified.sourceAtOffset(editedStart)?.line).toBe(201)
  expect(unified!.modified.offsetAtSource({ side: 'modified', line: 201, column: 0 })).toBe(
    editedStart,
  )

  // Switch to split mode on the same large document
  diff.configure({
    source: { kind: 'live', original, path: 'large.ts' },
    mode: 'split',
    syntaxHighlight: false,
    onProjectionChange: (projection) => projections.push(projection),
  })
  await diff.whenSettled()

  const split = diff.getProjection()
  expect(split?.mode).toBe('split')
  expect(split?.original).not.toBeNull()
  expect(split?.original?.text).toBe(original)
  expect(split?.original?.rows.some((row) => row.type === 'deletion')).toBe(true)
  expect(split?.modified.rows.some((row) => row.type === 'addition')).toBe(true)
})

test('real Worker burst typing skips stale intermediate projections and settles exact final state', async () => {
  const original = makeLargeDocument(450)
  const observedHunkTexts: string[][] = []
  const { editor, diff } = mountLive(
    {
      source: { kind: 'live', original, path: 'burst.ts' },
      mode: 'unified',
      syntaxHighlight: false,
      onProjectionChange: (projection) => {
        const added = projection.file.hunks.flatMap((hunk) =>
          hunk.lines.filter((line) => line.type === 'addition').map((line) => line.text),
        )
        observedHunkTexts.push(added)
      },
    },
    original,
  )

  await diff.whenSettled()
  observedHunkTexts.length = 0

  // Synchronous burst B -> C -> D before worker replies
  replaceLine(editor, 50, 'const burst_B = 1')
  replaceLine(editor, 150, 'const burst_C = 2')
  replaceLine(editor, 250, 'const burst_D = 3')

  await diff.whenSettled()

  expect(observedHunkTexts).toHaveLength(1)
  expect(observedHunkTexts[0]).toEqual([
    'const burst_B = 1',
    'const burst_C = 2',
    'const burst_D = 3',
  ])
})

test('onProjectionChange without reading lazy fields avoids full-document readRange on single-line edit', async () => {
  const original = makeLargeDocument(400)
  let projectionEvents = 0
  let lastHunkCount = 0
  const { editor, diff } = mountLive(
    {
      source: { kind: 'live', original, path: 'lazy.ts' },
      mode: 'unified',
      syntaxHighlight: false,
      onProjectionChange: (projection) => {
        projectionEvents += 1
        lastHunkCount = projection.file.hunks.length
      },
    },
    original,
  )

  await diff.whenSettled()
  projectionEvents = 0

  // Apply single-line edit and spy on full-document readRange calls on the resulting snapshot
  replaceLine(editor, 100, 'const lazy_edit = 1')
  const editedSnapshot = editor.getTextSnapshot()
  const readRangeSpy = vi.spyOn(editedSnapshot, 'readRange')

  await diff.whenSettled()

  expect(projectionEvents).toBe(1)
  expect(lastHunkCount).toBe(1)
  const fullReads = readRangeSpy.mock.calls.filter(
    ([start, end]) => start === 0 && end === editedSnapshot.length,
  )
  expect(fullReads).toHaveLength(0)

  // Verify the published pane still exposes lazy getters cleanly
  const projection = diff.getProjection()!
  expect(Object.getOwnPropertyDescriptor(projection.modified, 'rows')?.get).toBeTypeOf('function')
  expect(Object.getOwnPropertyDescriptor(projection.modified, 'mappings')?.get).toBeTypeOf(
    'function',
  )
  expect(Object.getOwnPropertyDescriptor(projection.modified, 'text')?.get).toBeTypeOf('function')
  expect(Object.getOwnPropertyDescriptor(projection.file, 'oldLines')?.get).toBeTypeOf('function')
  expect(Object.getOwnPropertyDescriptor(projection.file, 'newLines')?.get).toBeTypeOf('function')
})

test('source.original change mid-flight settles to the new baseline', async () => {
  const originalA = makeLargeDocument(400, 'const baselineA')
  const originalB = makeLargeDocument(400, 'const baselineB')
  const { editor, diff } = mountLive(
    {
      source: { kind: 'live', original: originalA, path: 'rebaseline.ts' },
      mode: 'unified',
      syntaxHighlight: false,
    },
    originalA,
  )

  await diff.whenSettled()

  // Trigger an edit diff against originalA, then immediately change original to originalB
  replaceLine(editor, 10, 'const midflight = 1')
  diff.configure({
    source: { kind: 'live', original: originalB, path: 'rebaseline.ts' },
    mode: 'unified',
    syntaxHighlight: false,
  })

  await diff.whenSettled()

  const projection = diff.getProjection()!
  expect(projection.file.oldLines[0]).toContain('const baselineB_0')
  expect(projection.file.hunks.length).toBeGreaterThan(0)
})

test('split mode preserves original pane text and vertical scroll on modified edits', async () => {
  const original = makeLargeDocument(400)
  const { editor, diff } = mountLive(
    {
      source: { kind: 'live', original, path: 'scroll.ts' },
      mode: 'split',
      syntaxHighlight: false,
    },
    original,
  )

  await diff.whenSettled()
  const originalEditor = diff.originalEditor!
  expect(originalEditor).not.toBeNull()
  const setTextSpy = vi.spyOn(originalEditor, 'setText')

  editor.setScrollPosition({ top: 480 })
  replaceLine(editor, 200, 'const scrolled_edit = 1')
  await diff.whenSettled()

  expect(setTextSpy).not.toHaveBeenCalled()
  expect(originalEditor.getScrollPosition().top).toBe(editor.getScrollPosition().top)
})

test('falls back synchronously when Worker is unavailable and disposes cleanly', async () => {
  const original = makeLargeDocument(320)
  const realWorker = globalThis.Worker
  vi.stubGlobal('Worker', undefined)
  try {
    const { editor, diff } = mountLive(
      {
        source: { kind: 'live', original, path: 'fallback.ts' },
        mode: 'unified',
        syntaxHighlight: false,
      },
      original,
    )
    replaceLine(editor, 120, 'const fallback_edit = 1')
    // Synchronous fallback already settled without needing Worker
    expect(diff.getProjection()?.file.hunks).toHaveLength(1)
    await diff.whenSettled()
  } finally {
    vi.stubGlobal('Worker', realWorker)
  }
})
