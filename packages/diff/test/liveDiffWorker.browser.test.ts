import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import {
  createEditorBufferSession,
  createEditorTextBuffer,
  EditorTokenStore,
  toEditorTokenStore,
} from '@singapore-editor/core'
import { createEditorHighlighterOperation } from '@singapore-editor/core/internals'
import {
  createDiffPlugin,
  diffRowAtEvent,
  type DiffOptions,
  type DiffProjection,
} from '../src/editor'
import { createTextDiff } from '../src/model'
import { joinRenderLines, splitTextLines } from '../src/lines'
import type { LiveDiffWorkerRequest } from '../src/liveDiffProtocol'

const cleanup: (() => void)[] = []

afterEach(() => {
  for (const dispose of cleanup.splice(0).toReversed()) dispose()
})

function makeLargeDocument(lineCount: number, prefix = 'const value'): string {
  const lines = Array.from(
    { length: lineCount },
    (_, index) => `${prefix}_${index} = "payload_${String(index).padStart(5, '0')}_abcdefghij"`,
  )
  return `${lines.join('\n')}\n`
}

function mountLive(options: DiffOptions, initialText?: string) {
  const host = document.createElement('div')
  host.style.cssText = 'width: 720px; height: 320px'
  document.body.append(host)
  cleanup.push(() => host.remove())
  const diff = createDiffPlugin(options)
  const editor = new Editor(host, { plugins: [diff] })
  cleanup.push(() => editor.dispose())
  if (initialText !== undefined) editor.setText(initialText)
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

test('real Worker receives incremental edit without full-document reads during dispatch, settlement, or clicks', async () => {
  const original = makeLargeDocument(400)
  const postedRequests: LiveDiffWorkerRequest[] = []
  const realPostMessage = Worker.prototype.postMessage
  const spyPost = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
    this: Worker,
    message: unknown,
  ) {
    postedRequests.push(message as LiveDiffWorkerRequest)
    realPostMessage.call(this, message)
  })
  cleanup.push(() => spyPost.mockRestore())

  let projectionEvents = 0
  let lastHunkCount = 0
  const { editor, diff, host } = mountLive(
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
  expect(postedRequests[0]?.kind).toBe('init')
  postedRequests.length = 0
  projectionEvents = 0

  // Spy on snapshot reads BEFORE dispatch so synchronous dispatch is covered too
  const snapshotProto = Object.getPrototypeOf(editor.getTextSnapshot()) as {
    readRange(start: number, end: number): string
  }
  const origReadRange = snapshotProto.readRange
  const fullReadCalls: [number, number][] = []
  const activeReadSpy = vi.spyOn(snapshotProto, 'readRange').mockImplementation(function (
    this: { readonly length: number },
    start: number,
    end: number,
  ) {
    if (start === 0 && end === this.length && this.length > 1000) {
      fullReadCalls.push([start, end])
    }
    return origReadRange.call(this, start, end)
  })
  cleanup.push(() => activeReadSpy.mockRestore())

  replaceLine(editor, 100, 'const lazy_edit = 1')
  await diff.whenSettled()

  expect(postedRequests.map((request) => request.kind)).toEqual(['edit'])
  expect(projectionEvents).toBe(1)
  expect(lastHunkCount).toBe(1)
  expect(fullReadCalls).toHaveLength(0)

  // Clicking a visible row must not materialize the whole live pane
  const visibleRow = host.querySelector<HTMLElement>('[data-editor-virtual-row]')!
  expect(visibleRow).not.toBeNull()
  const rect = visibleRow.getBoundingClientRect()
  const clickEvent = new MouseEvent('click', {
    bubbles: true,
    clientX: rect.left + 8,
    clientY: rect.top + 8,
    button: 0,
  })
  visibleRow.dispatchEvent(
    new MouseEvent('mousedown', {
      bubbles: true,
      clientX: rect.left + 8,
      clientY: rect.top + 8,
      button: 0,
    }),
  )
  visibleRow.dispatchEvent(clickEvent)
  const hit = diffRowAtEvent(clickEvent)
  expect(hit?.mapping.buffer?.row).toBeDefined()
  expect(fullReadCalls).toHaveLength(0)

  const projection = diff.getProjection()!
  expect(Object.getOwnPropertyDescriptor(projection.modified, 'rows')?.get).toBeTypeOf('function')
  expect(Object.getOwnPropertyDescriptor(projection.modified, 'mappings')?.get).toBeTypeOf(
    'function',
  )
  expect(Object.getOwnPropertyDescriptor(projection.modified, 'text')?.get).toBeTypeOf('function')
  expect(Object.getOwnPropertyDescriptor(projection.file, 'oldLines')?.get).toBeTypeOf('function')
  expect(Object.getOwnPropertyDescriptor(projection.file, 'newLines')?.get).toBeTypeOf('function')
})

test('logical-only document commit while worker diff is in flight still publishes settled hunks', async () => {
  const original = makeLargeDocument(320)
  const buffer = createEditorTextBuffer(original)
  const session = createEditorBufferSession(buffer)
  const { editor, diff } = mountLive({
    source: { kind: 'live', original, path: 'logical.ts' },
    mode: 'unified',
    syntaxHighlight: false,
  })
  editor.attachSession(session)

  await diff.whenSettled()
  expect(diff.getProjection()?.file.hunks).toEqual([])

  replaceLine(editor, 40, 'const logical_edited = true')
  buffer.reconcile(buffer.getSnapshot(), [], { edits: [] })

  await diff.whenSettled()
  expect(diff.getProjection()?.file.hunks).toHaveLength(1)
})

test('Worker constructor SecurityError falls back synchronously when growing from small to large file', async () => {
  const original = 'const one = 1\n'
  const realWorker = globalThis.Worker
  const ThrowingWorker = function () {
    throw new DOMException('Worker blocked by CSP', 'SecurityError')
  } as unknown as typeof Worker
  vi.stubGlobal('Worker', ThrowingWorker)
  try {
    const { editor, diff } = mountLive(
      {
        source: { kind: 'live', original, path: 'csp.ts' },
        mode: 'unified',
        syntaxHighlight: false,
      },
      original,
    )
    expect(diff.getProjection()?.file.hunks).toEqual([])

    const large = makeLargeDocument(320)
    editor.setText(large)
    await diff.whenSettled()

    expect(diff.getProjection()?.file.hunks).toHaveLength(1)
    expect(diff.getProjection()?.modified.text).toBe(large)
  } finally {
    vi.stubGlobal('Worker', realWorker)
  }
})

test('a crashed Worker is replaced and the large diff settles in the fresh worker', async () => {
  const original = makeLargeDocument(320)
  const RealWorker = globalThis.Worker
  const crashing = URL.createObjectURL(
    new Blob(['throw new Error("live diff worker crashed")'], { type: 'text/javascript' }),
  )
  let constructed = 0
  class RecoveringWorker extends RealWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      constructed += 1
      super(constructed === 1 ? crashing : url, constructed === 1 ? undefined : options)
    }
  }
  vi.stubGlobal('Worker', RecoveringWorker)
  try {
    const { editor, diff } = mountLive(
      {
        source: { kind: 'live', original, path: 'recover.ts' },
        mode: 'unified',
        syntaxHighlight: false,
      },
      original,
    )
    replaceLine(editor, 120, 'const recovered_edit = 1')
    await diff.whenSettled()

    expect(constructed).toBe(2)
    expect(diff.getProjection()?.file.hunks).toHaveLength(1)
    const snapshot = editor.getTextSnapshot()
    expect(diff.getProjection()?.modified.text).toBe(snapshot.readRange(0, snapshot.length))
  } finally {
    vi.stubGlobal('Worker', RealWorker)
    URL.revokeObjectURL(crashing)
  }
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

test('disposing while a real Worker request is pending terminates the worker and resolves whenSettled', async () => {
  const original = makeLargeDocument(450)
  const terminateSpy = vi.spyOn(Worker.prototype, 'terminate')
  cleanup.push(() => terminateSpy.mockRestore())

  const { editor, diff } = mountLive(
    {
      source: { kind: 'live', original, path: 'dispose-pending.ts' },
      mode: 'unified',
      syntaxHighlight: false,
    },
    original,
  )

  await diff.whenSettled()
  replaceLine(editor, 200, 'const disposed_midflight = true')
  const pendingSettle = diff.whenSettled()
  editor.dispose()

  await pendingSettle
  expect(terminateSpy).toHaveBeenCalledTimes(1)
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
    expect(diff.getProjection()?.file.hunks).toHaveLength(1)
    await diff.whenSettled()
  } finally {
    vi.stubGlobal('Worker', realWorker)
  }
})

test('removing a snapshot diff syntaxBackend clears stale editor tokens when pane text is unchanged', async () => {
  const source = {
    kind: 'snapshot' as const,
    original: 'const a = 1\n',
    modified: 'const a = 2\n',
    path: 'tokens.ts',
  }
  const createSession = () => ({
    dispose: vi.fn(),
    analyze: async () => ({
      tokens: EditorTokenStore.fromTokens([
        { start: 0, end: 5, style: { color: '#ff0000' } },
        { start: 6, end: 7, style: { color: '#00ff00' } },
      ]),
    }),
  })
  const syntaxBackend = {
    kind: 'highlighter' as const,
    provider: { operation: createEditorHighlighterOperation(createSession) },
  }
  const setTokensSpy = vi.spyOn(Editor.prototype, 'setTokens')
  try {
    const { diff } = mountLive({
      source,
      mode: 'unified',
      syntaxBackend,
      syntaxHighlight: true,
    })

    await expect.poll(() => diff.getProjection()?.modified.tokens.length ?? 0).toBe(4)
    await expect
      .poll(() => {
        const last = setTokensSpy.mock.calls.at(-1)?.[0]
        return last ? toEditorTokenStore(last).toTokens().length : 0
      })
      .toBe(4)

    diff.configure({
      source,
      mode: 'unified',
      syntaxBackend: undefined,
      syntaxHighlight: true,
    })

    expect(diff.getProjection()?.modified.tokens).toHaveLength(0)
    const lastAfterClear = setTokensSpy.mock.calls.at(-1)?.[0]
    expect(lastAfterClear).toBeDefined()
    expect(toEditorTokenStore(lastAfterClear!).toTokens()).toHaveLength(0)
  } finally {
    setTokensSpy.mockRestore()
  }
})
