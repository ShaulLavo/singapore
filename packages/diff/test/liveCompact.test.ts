import { describe, expect, test, vi } from 'vitest'
import { createStringTextSnapshot, type TextEdit } from '@singapore-editor/core'
import { DocumentEditChain } from '@singapore-editor/core/internals'
import { createDiffPaneRows, diffSourceOffsets } from '../src/browserProjection'
import { joinRenderLines, splitTextLines } from '../src/lines'
import {
  createCompactModifiedPaneRows,
  createCompactOriginalPaneRows,
  createLazyLiveDiffFile,
  createOriginalTextIndex,
  shiftLiveHunksForEdits,
} from '../src/liveCompact'
import {
  applyLiveTextEdits,
  computeLiveDiffHunks,
  normalizeOriginalSource,
  type LiveDiffWorkerReply,
  type LiveDiffWorkerRequest,
} from '../src/liveDiffProtocol'
import { LiveDiffWorkerClient, type LiveDiffSyncBridge } from '../src/liveDiffWorkerClient'
import { equalizeRows, liveSplitRows, liveUnifiedRows } from '../src/liveProjection'
import { createTextDiff } from '../src/model'

type PendingWorkerMessage = {
  readonly request: LiveDiffWorkerRequest
  deliver(): void
}

class ControllableMockWorker {
  readonly posted: LiveDiffWorkerRequest[] = []
  readonly pending: PendingWorkerMessage[] = []
  terminated = false

  private readonly messageListeners = new Set<(event: MessageEvent<LiveDiffWorkerReply>) => void>()
  private readonly errorListeners = new Set<(event: ErrorEvent) => void>()
  private baselineGeneration = -1
  private original = normalizeOriginalSource('')
  private modifiedText = ''
  private path = ''

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (typeof listener !== 'function') return
    if (type === 'message') {
      this.messageListeners.add(listener as (event: MessageEvent<LiveDiffWorkerReply>) => void)
      return
    }
    if (type === 'error') {
      this.errorListeners.add(listener as (event: ErrorEvent) => void)
    }
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (typeof listener !== 'function') return
    if (type === 'message') {
      this.messageListeners.delete(listener as (event: MessageEvent<LiveDiffWorkerReply>) => void)
      return
    }
    if (type === 'error') {
      this.errorListeners.delete(listener as (event: ErrorEvent) => void)
    }
  }

  postMessage(request: LiveDiffWorkerRequest): void {
    this.posted.push(request)
    this.pending.push({
      request,
      deliver: () => this.deliverRequest(request),
    })
  }

  terminate(): void {
    this.terminated = true
  }

  emitError(message: string): void {
    const event = new ErrorEvent('error', { message, error: new Error(message) })
    for (const listener of this.errorListeners) listener(event)
  }

  private deliverRequest(request: LiveDiffWorkerRequest): void {
    if (request.kind === 'init') {
      this.baselineGeneration = request.baselineGeneration
      this.original = normalizeOriginalSource(request.originalText)
      this.modifiedText = request.modifiedText
      this.path = request.path
    } else if (request.baselineGeneration !== this.baselineGeneration) {
      return
    } else if (request.kind === 'edit') {
      this.modifiedText = applyLiveTextEdits(this.modifiedText, request.edits)
    } else {
      this.modifiedText = request.modifiedText
    }
    const result = computeLiveDiffHunks(this.original, this.modifiedText, this.path)
    const reply: LiveDiffWorkerReply = {
      ...result,
      requestId: request.requestId,
      baselineGeneration: this.baselineGeneration,
    }
    const event = { data: reply } as MessageEvent<LiveDiffWorkerReply>
    for (const listener of this.messageListeners) listener(event)
  }
}

function buildReferenceLiveFile(original: string, modified: string, path = 'sample.ts') {
  const normalizedOriginal = splitTextLines(original).join('\n')
  return createTextDiff({
    oldFile: { path, text: joinRenderLines([{ text: normalizedOriginal }]) },
    newFile: { path, text: joinRenderLines([{ text: modified }]) },
    contextLines: 0,
  })
}

function assertPaneParity(
  actual: ReturnType<typeof createCompactModifiedPaneRows>,
  expected: ReturnType<typeof createDiffPaneRows>,
  textLength: number,
  checkOriginalSide: boolean,
) {
  expect([...actual.decorations.entries()]).toEqual([...expected.decorations.entries()])
  expect(actual.injectedRows).toEqual(expected.injectedRows)
  expect(actual.inlineRanges).toEqual(expected.inlineRanges)
  expect(actual.digits).toEqual(expected.digits)

  for (let row = 0; row < expected.contentRows.length + 1; row++) {
    expect(actual.bufferRow(row)).toEqual(expected.bufferRow(row))
  }
  for (const injected of expected.injectedRows) {
    expect(actual.injectedRow(injected.id)).toEqual(expected.injectedRow(injected.id))
  }
  for (let offset = 0; offset <= textLength; offset++) {
    expect(actual.sourceAtOffset(offset)).toEqual(expected.sourceAtOffset(offset))
    expect(actual.sourceAtOffset(offset, 'modified')).toEqual(
      expected.sourceAtOffset(offset, 'modified'),
    )
    if (checkOriginalSide) {
      expect(actual.sourceAtOffset(offset, 'original')).toEqual(
        expected.sourceAtOffset(offset, 'original'),
      )
    }
  }
  for (const mapping of expected.mappings) {
    if (mapping.modified) {
      expect(
        actual.offsetAtSource({ side: 'modified', line: mapping.modified.line, column: 0 }),
      ).toBe(expected.offsetAtSource({ side: 'modified', line: mapping.modified.line, column: 0 }))
    }
    if (mapping.original && checkOriginalSide) {
      expect(
        actual.offsetAtSource({ side: 'original', line: mapping.original.line, column: 0 }),
      ).toBe(expected.offsetAtSource({ side: 'original', line: mapping.original.line, column: 0 }))
    }
  }
  expect(actual.text).toBe(expected.text)
  expect(actual.rows).toEqual(expected.rows)
  expect(actual.mappings).toEqual(expected.mappings)
}

const PARITY_CASES = [
  { name: 'both empty', original: '', modified: '' },
  { name: 'empty to single line', original: '', modified: 'hello' },
  { name: 'single line to empty', original: 'hello', modified: '' },
  { name: 'identical trailing newline', original: 'a\nb\n', modified: 'a\nb\n' },
  { name: 'insert at start', original: 'b\nc\n', modified: 'a\nb\nc\n' },
  { name: 'delete at start', original: 'a\nb\nc\n', modified: 'b\nc\n' },
  {
    name: 'replace middle with inline ranges',
    original: 'a\nconst x = 1\nc\n',
    modified: 'a\nconst x = 2\nc\n',
  },
  {
    name: 'multi-hunk insert and delete',
    original: '1\n2\n3\n4\n5\n',
    modified: '1\n2a\n2b\n3\n5\n6\n',
  },
  { name: 'trailing newline removed', original: 'a\nb\n', modified: 'a\nb' },
  { name: 'trailing newline added', original: 'a\nb', modified: 'a\nb\n' },
  {
    name: 'crlf original',
    original: 'keep\r\nconst v = 1\r\ndrop\r\ntail\r\n',
    modified: 'keep\nconst v = 2\ntail\nadded\n',
  },
  {
    name: 'lone cr inside original',
    original: 'keep\rmore\nconst v = 1\n',
    modified: 'keep\nmore\nconst v = 2\n',
  },
  { name: 'leading bom', original: '\uFEFFkeep\nconst v = 1\n', modified: 'keep\nconst v = 2\n' },
  {
    name: 'two leading boms',
    original: '\uFEFF\uFEFFkeep\nconst v = 1\n',
    modified: '\uFEFFkeep\nconst v = 2\n',
  },
] as const

describe('compact live diff panes', () => {
  test.each(PARITY_CASES)('unified & split parity: $name', ({ original, modified }) => {
    const source = { kind: 'live' as const, original, path: 'sample.ts' }
    const originalIndex = createOriginalTextIndex(original)
    const snapshot = createStringTextSnapshot(modified)
    const result = computeLiveDiffHunks(originalIndex.normalized, modified, 'sample.ts')
    const lazyFile = createLazyLiveDiffFile(source, snapshot, result)
    const referenceFile = buildReferenceLiveFile(original, modified)
    const referenceOffsets = diffSourceOffsets(referenceFile)

    const unifiedCompact = createCompactModifiedPaneRows(
      lazyFile,
      result,
      snapshot,
      originalIndex,
      'unified',
    )
    const unifiedExpected = createDiffPaneRows(
      referenceFile,
      referenceOffsets,
      liveUnifiedRows(referenceFile),
      true,
      modified,
    )
    assertPaneParity(unifiedCompact, unifiedExpected, modified.length, true)

    const split = liveSplitRows(referenceFile)
    const [expectedOrigRows, expectedModRows] = equalizeRows(split.leftRows, split.rightRows)
    const splitModCompact = createCompactModifiedPaneRows(
      lazyFile,
      result,
      snapshot,
      originalIndex,
      'split',
    )
    const splitModExpected = createDiffPaneRows(
      referenceFile,
      referenceOffsets,
      expectedModRows,
      true,
      modified,
    )
    assertPaneParity(splitModCompact, splitModExpected, modified.length, false)

    const splitOrigCompact = createCompactOriginalPaneRows(lazyFile, result, originalIndex)
    const splitOrigExpected = createDiffPaneRows(
      referenceFile,
      referenceOffsets,
      expectedOrigRows,
      false,
      originalIndex.normalized.text,
    )
    assertPaneParity(
      splitOrigCompact,
      splitOrigExpected,
      originalIndex.normalized.text.length,
      true,
    )

    expect(lazyFile.oldLines).toEqual(referenceFile.oldLines)
    expect(lazyFile.newLines).toEqual(referenceFile.newLines)
  })

  test('compact panes do not materialize full text until lazy getters are read', () => {
    const lines = Array.from({ length: 1_000 }, (_, i) => `line ${i}`)
    const original = `${lines.join('\n')}\n`
    const modifiedLines = lines.slice()
    modifiedLines[500] = 'line 500 edited'
    const modified = `${modifiedLines.join('\n')}\n`

    const snapshot = createStringTextSnapshot(modified)
    const readRangeSpy = vi.spyOn(snapshot, 'readRange')
    const originalIndex = createOriginalTextIndex(original)
    const result = computeLiveDiffHunks(originalIndex.normalized, modified, 'big.ts')
    const lazyFile = createLazyLiveDiffFile(
      { kind: 'live', original, path: 'big.ts' },
      snapshot,
      result,
    )

    const pane = createCompactModifiedPaneRows(lazyFile, result, snapshot, originalIndex, 'unified')
    expect(pane.decorations.size).toBe(1)
    expect(pane.injectedRows).toHaveLength(1)
    expect(pane.bufferRow(500)?.row.type).toBe('addition')
    expect(pane.sourceAtOffset(snapshot.lineStart(500))?.line).toBe(501)
    expect(pane.offsetAtSource({ side: 'modified', line: 501, column: 0 })).toBe(
      snapshot.lineStart(500),
    )

    const fullReads = readRangeSpy.mock.calls.filter(
      ([start, end]) => start === 0 && end === snapshot.length,
    )
    expect(fullReads).toHaveLength(0)

    // Reading lazy getters materializes once and caches
    expect(pane.rows.length).toBe(1_002)
    expect(lazyFile.newLines.length).toBe(1_001)
  })

  test('shiftLiveHunksForEdits shifts hunk line numbers across inserted and removed lines', () => {
    const original = 'a\nb\nc\nd\ne\n'
    const baseText = 'a\nb\nc\nD\ne\n'
    const baseSnapshot = createStringTextSnapshot(baseText)
    const originalIndex = createOriginalTextIndex(original)
    const baseResult = computeLiveDiffHunks(originalIndex.normalized, baseText, 'shift.ts')
    expect(baseResult.hunks[0]?.newStart).toBe(4)

    const insertAtTop: TextEdit = { from: 0, to: 0, text: 'x\ny\n' }
    const nextText = applyLiveTextEdits(baseText, [insertAtTop])
    const nextSnapshot = createStringTextSnapshot(nextText)
    const shifted = shiftLiveHunksForEdits(baseResult, baseSnapshot, [insertAtTop], nextSnapshot)
    expect(shifted.hunks[0]?.newStart).toBe(6)
    expect(shifted.hunks[0]?.lines.find((l) => l.type === 'addition')?.newLineNumber).toBe(6)
  })
  test('shiftLiveHunksForEdits drops hunks crossed by a multiline deletion and keeps surviving hunks sorted', () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line_${index + 1}`)
    const original = `${lines.join('\n')}\n`
    const modifiedLines = lines.slice()
    modifiedLines[2] = 'line_3_edited'
    modifiedLines[5] = 'line_6_edited'
    modifiedLines[14] = 'line_15_edited'
    const baseText = `${modifiedLines.join('\n')}\n`
    const baseSnapshot = createStringTextSnapshot(baseText)
    const originalIndex = createOriginalTextIndex(original)
    const baseResult = computeLiveDiffHunks(originalIndex.normalized, baseText, 'multiline.ts')
    expect(baseResult.hunks.map((hunk) => hunk.newStart)).toEqual([3, 6, 15])

    // Delete lines 4 through 13 (1-based), which crosses hunk at line 6
    const from = baseSnapshot.lineStart(3)
    const to = baseSnapshot.lineStart(13)
    const deleteLines4To13: TextEdit = { from, to, text: '' }
    const nextText = applyLiveTextEdits(baseText, [deleteLines4To13])
    const nextSnapshot = createStringTextSnapshot(nextText)
    const shifted = shiftLiveHunksForEdits(
      baseResult,
      baseSnapshot,
      [deleteLines4To13],
      nextSnapshot,
    )

    // Line 3 stays at 3, crossed line 6 is dropped, line 15 shifts to 5 (sorted!)
    expect(shifted.hunks.map((hunk) => hunk.newStart)).toEqual([3, 5])
    const lazyFile = createLazyLiveDiffFile(
      { kind: 'live', original, path: 'multiline.ts' },
      nextSnapshot,
      shifted,
    )
    const pane = createCompactModifiedPaneRows(
      lazyFile,
      shifted,
      nextSnapshot,
      originalIndex,
      'unified',
    )
    expect(pane.decorations.has(0)).toBe(false)
    expect(pane.decorations.has(2)).toBe(true)
    expect(pane.decorations.has(4)).toBe(true)
    expect(pane.injectedRows.some((row) => row.anchorBufferRow === 0)).toBe(false)
  })

  test('shiftLiveHunksForEdits preserves and shifts an intact hunk when deleting full lines up to its start', () => {
    const lines = Array.from({ length: 10 }, (_, index) => `line_${index + 1}`)
    const original = `${lines.join('\n')}\n`
    const modifiedLines = lines.slice()
    modifiedLines[5] = 'line_6_edited'
    const baseText = `${modifiedLines.join('\n')}\n`
    const baseSnapshot = createStringTextSnapshot(baseText)
    const originalIndex = createOriginalTextIndex(original)
    const baseResult = computeLiveDiffHunks(originalIndex.normalized, baseText, 'boundary.ts')
    expect(baseResult.hunks.map((hunk) => hunk.newStart)).toEqual([6])

    // Delete full lines 3..5 up to lineStart(5) (the start of line 6)
    const deleteLines3To5: TextEdit = {
      from: baseSnapshot.lineStart(2),
      to: baseSnapshot.lineStart(5),
      text: '',
    }
    const afterDeleteText = applyLiveTextEdits(baseText, [deleteLines3To5])
    const afterDeleteSnapshot = createStringTextSnapshot(afterDeleteText)
    const shifted = shiftLiveHunksForEdits(
      baseResult,
      baseSnapshot,
      [deleteLines3To5],
      afterDeleteSnapshot,
    )
    expect(shifted.hunks.map((hunk) => hunk.newStart)).toEqual([3])
    expect(shifted.hunks[0]?.lines.find((line) => line.type === 'addition')?.newLineNumber).toBe(3)

    // Inserting a whole line right at lineStart(5) also preserves and shifts line 6 -> line 7
    const insertWholeLineBefore6: TextEdit = {
      from: baseSnapshot.lineStart(5),
      to: baseSnapshot.lineStart(5),
      text: 'inserted_before_6\n',
    }
    const afterInsertText = applyLiveTextEdits(baseText, [insertWholeLineBefore6])
    const afterInsertSnapshot = createStringTextSnapshot(afterInsertText)
    const shiftedDown = shiftLiveHunksForEdits(
      baseResult,
      baseSnapshot,
      [insertWholeLineBefore6],
      afterInsertSnapshot,
    )
    expect(shiftedDown.hunks.map((hunk) => hunk.newStart)).toEqual([7])

    // Deleting from mid-line 3 up to lineStart(5) merges line 6 onto line 3, so line 6 is touched and dropped
    const mergeMidLine3Into6: TextEdit = {
      from: baseSnapshot.lineStart(2) + 2,
      to: baseSnapshot.lineStart(5),
      text: '',
    }
    const afterMergeText = applyLiveTextEdits(baseText, [mergeMidLine3Into6])
    const afterMergeSnapshot = createStringTextSnapshot(afterMergeText)
    const droppedOnMerge = shiftLiveHunksForEdits(
      baseResult,
      baseSnapshot,
      [mergeMidLine3Into6],
      afterMergeSnapshot,
    )
    expect(droppedOnMerge.hunks).toEqual([])
  })
})

describe('LiveDiffWorkerClient protocol', () => {
  function setupChain(initialText: string) {
    const chain = new DocumentEditChain(0, 0)
    let text = initialText
    let snapshot = createStringTextSnapshot(text)

    const bridge: LiveDiffSyncBridge = {
      getSyncPoint: () => chain.point,
      getTextSnapshot: () => snapshot,
      changesBetween: (base, target) => chain.changesSince(base, null, target),
    }

    function applyEdit(edits: readonly TextEdit[] | null, nextText: string) {
      const rev = chain.point.revision
      text = nextText
      snapshot = createStringTextSnapshot(text)
      chain.record({
        edits,
        logicalRevisionCount: 1,
        logicalRevisionScope: null,
        revisionBefore: rev,
        revisionAfter: rev + 1,
        textChanged: true,
      })
      return { point: chain.point, snapshot }
    }

    function commitLogicalOnly() {
      const rev = chain.point.revision
      chain.record({
        edits: [],
        logicalRevisionCount: 1,
        logicalRevisionScope: null,
        revisionBefore: rev,
        revisionAfter: rev + 1,
        textChanged: false,
      })
      return chain.point
    }

    return {
      chain,
      bridge,
      get text() {
        return text
      },
      get snapshot() {
        return snapshot
      },
      get point() {
        return chain.point
      },
      applyEdit,
      commitLogicalOnly,
    }
  }

  test('burst typing A -> B -> C preserves workerAckPoint segment identity, skips publishing stale B, and sends incremental B -> C without resync', async () => {
    const worker = new ControllableMockWorker()
    const published: { text: string; hunks: number }[] = []
    const client = new LiveDiffWorkerClient({
      createWorker: () => worker as unknown as Worker,
      syncMaxLines: 0,
      syncMaxBytes: 0,
      onResult: (event) => {
        published.push({
          text: event.targetSnapshot.readRange(0, event.targetSnapshot.length),
          hunks: event.result.hunks.length,
        })
      },
    })

    const original = 'line1\nline2\nline3\n'
    const doc = setupChain(original)

    // Initial mount at A
    expect(client.request(original, 'test.ts', doc.point, doc.snapshot, doc.bridge)).toBeNull()
    expect(worker.posted).toHaveLength(1)
    expect(worker.posted[0]?.kind).toBe('init')
    worker.pending.shift()!.deliver()
    expect(published).toEqual([{ text: original, hunks: 0 }])
    const pointA = doc.point
    expect(client.currentWorkerAckPoint).toBe(pointA)

    // Edit B dispatched while idle
    const editB: TextEdit = { from: 6, to: 11, text: 'LINE2' }
    const stateB = doc.applyEdit([editB], applyLiveTextEdits(doc.text, [editB]))
    client.request(original, 'test.ts', stateB.point, stateB.snapshot, doc.bridge)
    expect(worker.posted).toHaveLength(2)
    expect(worker.posted[1]?.kind).toBe('edit')

    // Edit C arrives BEFORE B settles in worker
    const editC: TextEdit = { from: 12, to: 17, text: 'LINE3' }
    const stateC = doc.applyEdit([editC], applyLiveTextEdits(doc.text, [editC]))
    client.request(original, 'test.ts', stateC.point, stateC.snapshot, doc.bridge)
    expect(worker.posted).toHaveLength(2)

    const settledPromise = client.whenSettled()

    // Now B returns from worker: must advance workerAckPoint to B, NOT publish stale B,
    // and dispatch incremental edit(B -> C) (NOT resync!)
    worker.pending.shift()!.deliver()
    expect(client.currentWorkerAckPoint).toBe(stateB.point)
    expect(published).toHaveLength(1)
    expect(worker.posted).toHaveLength(3)
    expect(worker.posted[2]?.kind).toBe('edit')
    if (worker.posted[2]?.kind === 'edit') {
      expect(worker.posted[2].edits).toEqual([editC])
    }

    // Now C returns: settles and publishes exact C
    worker.pending.shift()!.deliver()
    await settledPromise
    expect(client.currentWorkerAckPoint).toBe(stateC.point)
    expect(client.currentPublishedPoint).toBe(stateC.point)
    expect(published).toHaveLength(2)
    expect(published[1]).toEqual({ text: 'line1\nLINE2\nLINE3\n', hunks: 1 })
    client.dispose()
    expect(worker.terminated).toBe(true)
  })

  test('falls back to resync on both null segment rotation and null delta.edits, then resumes incremental edits', () => {
    const worker = new ControllableMockWorker()
    const results: number[] = []
    const client = new LiveDiffWorkerClient({
      createWorker: () => worker as unknown as Worker,
      syncMaxLines: 0,
      syncMaxBytes: 0,
      onResult: (event) => results.push(event.result.hunks.length),
    })

    const original = 'a\nb\nc\n'
    const doc = setupChain(original)
    client.request(original, 'r.ts', doc.point, doc.snapshot, doc.bridge)
    worker.pending.shift()!.deliver()

    // Trigger #1: changesBetween returns null (segment rotation)
    doc.chain.rotate()
    const state1 = doc.applyEdit([{ from: 0, to: 1, text: 'A' }], 'A\nb\nc\n')
    client.request(original, 'r.ts', state1.point, state1.snapshot, doc.bridge)
    expect(worker.posted.at(-1)?.kind).toBe('resync')
    worker.pending.shift()!.deliver()

    // Trigger #2: delta.edits === null (non-incremental edit-chain record)
    const state2 = doc.applyEdit(null, 'A\nB\nc\n')
    client.request(original, 'r.ts', state2.point, state2.snapshot, doc.bridge)
    expect(worker.posted.at(-1)?.kind).toBe('resync')
    worker.pending.shift()!.deliver()

    // Subsequent normal edit resumes incremental 'edit'
    const state3 = doc.applyEdit([{ from: 4, to: 5, text: 'C' }], 'A\nB\nC\n')
    client.request(original, 'r.ts', state3.point, state3.snapshot, doc.bridge)
    expect(worker.posted.at(-1)?.kind).toBe('edit')
    worker.pending.shift()!.deliver()
    expect(results).toEqual([0, 1, 1, 1])
    client.dispose()
  })

  test('rejects late reply from superseded baselineGeneration when source.original changes mid-flight', () => {
    const worker = new ControllableMockWorker()
    const publishedGenerations: number[] = []
    const client = new LiveDiffWorkerClient({
      createWorker: () => worker as unknown as Worker,
      syncMaxLines: 0,
      syncMaxBytes: 0,
      onResult: (event) => publishedGenerations.push(event.baselineGeneration),
    })

    const doc = setupChain('x\ny\n')
    client.request('x\ny\n', 'g.ts', doc.point, doc.snapshot, doc.bridge)
    const gen1Pending = worker.pending.shift()!

    // Change original mid-flight before gen1 settles
    client.request('x\nz\n', 'g.ts', doc.point, doc.snapshot, doc.bridge)
    const gen2Pending = worker.pending.shift()!
    expect(worker.posted).toHaveLength(2)
    expect(worker.posted[1]?.kind).toBe('init')

    // Late gen1 reply arrives first -> must be ignored without advancing workerAckPoint
    gen1Pending.deliver()
    expect(publishedGenerations).toEqual([])
    expect(client.currentWorkerAckPoint).toBeNull()

    // Gen2 reply arrives -> accepted and published
    gen2Pending.deliver()
    expect(publishedGenerations).toEqual([2])
    expect(client.currentWorkerAckPoint).toBe(doc.point)
    client.dispose()
  })

  test('restarts a failed worker after a backoff without diffing large files on the calling thread', async () => {
    vi.useFakeTimers()
    try {
      const workers: ControllableMockWorker[] = []
      const errors: unknown[] = []
      const published: string[] = []
      const client = new LiveDiffWorkerClient({
        createWorker: () => {
          const worker = new ControllableMockWorker()
          workers.push(worker)
          return worker as unknown as Worker
        },
        syncMaxLines: 0,
        syncMaxBytes: 0,
        onResult: (event) =>
          published.push(event.targetSnapshot.readRange(0, event.targetSnapshot.length)),
        onError: (err) => errors.push(err),
      })

      const doc = setupChain('a\nb\n')
      expect(client.request('a\nb\n', 'e.ts', doc.point, doc.snapshot, doc.bridge)).toBeNull()
      const settled = client.whenSettled()
      workers[0]!.emitError('boom')
      expect(errors).toHaveLength(1)
      expect(workers[0]!.terminated).toBe(true)
      expect(published).toEqual([])
      expect(client.isPending).toBe(true)

      // Edits during the backoff wait for the fresh worker instead of running synchronously.
      const next = doc.applyEdit([{ from: 2, to: 3, text: 'B' }], 'a\nB\n')
      expect(client.request('a\nb\n', 'e.ts', next.point, next.snapshot, doc.bridge)).toBeNull()
      vi.advanceTimersByTime(99)
      expect(workers).toHaveLength(1)
      vi.advanceTimersByTime(1)
      expect(workers).toHaveLength(2)
      expect(workers[1]!.posted).toHaveLength(1)
      expect(workers[1]!.posted[0]).toMatchObject({ kind: 'init', modifiedText: 'a\nB\n' })
      workers[1]!.pending.shift()!.deliver()
      await settled
      expect(published).toEqual(['a\nB\n'])
      expect(client.currentWorkerAckPoint).toBe(next.point)

      // A reply resets recovery, so the next failure waits only the first delay again.
      const last = doc.applyEdit([{ from: 0, to: 1, text: 'A' }], 'A\nB\n')
      client.request('a\nb\n', 'e.ts', last.point, last.snapshot, doc.bridge)
      workers[1]!.emitError('boom again')
      vi.advanceTimersByTime(100)
      expect(workers).toHaveLength(3)
      workers[2]!.pending.shift()!.deliver()
      expect(published).toEqual(['a\nB\n', 'A\nB\n'])
      client.dispose()
      expect(workers[2]!.terminated).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  test('stops after bounded worker retries and starts a fresh worker on a request after the cooldown', async () => {
    vi.useFakeTimers()
    try {
      let attempts = 0
      let healthy = false
      const errors: unknown[] = []
      const published: number[] = []
      const workers: ControllableMockWorker[] = []
      const client = new LiveDiffWorkerClient({
        createWorker: () => {
          attempts += 1
          // A replacement constructor failure is an ordinary retry failure.
          if (!healthy && attempts === 2) throw new Error('UnknownError')
          const worker = new ControllableMockWorker()
          if (!healthy)
            worker.postMessage = () => {
              throw new Error('DataCloneError')
            }
          workers.push(worker)
          return worker as unknown as Worker
        },
        syncMaxLines: 0,
        syncMaxBytes: 0,
        onResult: (event) => published.push(event.result.hunks.length),
        onError: (err) => errors.push(err),
      })

      const doc = setupChain('a\nB\n')
      expect(client.request('a\nb\n', 'r.ts', doc.point, doc.snapshot, doc.bridge)).toBeNull()
      const settled = client.whenSettled()
      expect(attempts).toBe(1)
      vi.advanceTimersByTime(100)
      expect(attempts).toBe(2)
      vi.advanceTimersByTime(1_000)
      expect(attempts).toBe(3)
      vi.advanceTimersByTime(5_000)
      expect(attempts).toBe(4)
      await settled
      expect(errors).toHaveLength(4)
      expect(workers.every((worker) => worker.terminated)).toBe(true)
      expect(client.isPending).toBe(false)
      expect(published).toEqual([])

      // No timer keeps retrying, and requests inside the cooldown start no worker.
      vi.advanceTimersByTime(20_000)
      expect(client.request('a\nb\n', 'r.ts', doc.point, doc.snapshot, doc.bridge)).toBeNull()
      expect(attempts).toBe(4)
      expect(client.isPending).toBe(false)

      healthy = true
      vi.advanceTimersByTime(10_000)
      expect(client.request('a\nb\n', 'r.ts', doc.point, doc.snapshot, doc.bridge)).toBeNull()
      expect(attempts).toBe(5)
      workers.at(-1)!.pending.shift()!.deliver()
      expect(published).toEqual([1])

      // A reply resets recovery, so the next crash retries after the first delay again.
      const next = doc.applyEdit([{ from: 0, to: 1, text: 'A' }], 'A\nB\n')
      client.request('a\nb\n', 'r.ts', next.point, next.snapshot, doc.bridge)
      workers.at(-1)!.emitError('crash')
      vi.advanceTimersByTime(99)
      expect(attempts).toBe(5)
      vi.advanceTimersByTime(1)
      expect(attempts).toBe(6)
      client.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  test('an edit made while a worker failure is reported replaces the retried target', async () => {
    vi.useFakeTimers()
    try {
      const workers: ControllableMockWorker[] = []
      const published: string[] = []
      const doc = setupChain('a\nb\n')
      let client!: LiveDiffWorkerClient
      let reentered = false
      client = new LiveDiffWorkerClient({
        createWorker: () => {
          const worker = new ControllableMockWorker()
          workers.push(worker)
          return worker as unknown as Worker
        },
        syncMaxLines: 0,
        syncMaxBytes: 0,
        onResult: (event) =>
          published.push(event.targetSnapshot.readRange(0, event.targetSnapshot.length)),
        onError: () => {
          // Editor loggers run synchronously and may edit the document.
          if (reentered) return
          reentered = true
          const next = doc.applyEdit([{ from: 0, to: 1, text: 'A' }], 'A\nb\n')
          client.request('a\nb\n', 'e.ts', next.point, next.snapshot, doc.bridge)
        },
      })
      client.request('a\nb\n', 'e.ts', doc.point, doc.snapshot, doc.bridge)
      const settled = client.whenSettled()
      workers[0]!.emitError('boom')
      vi.advanceTimersByTime(100)
      expect(workers[1]!.posted[0]).toMatchObject({ kind: 'init', modifiedText: 'A\nb\n' })
      workers[1]!.pending.shift()!.deliver()
      await settled
      expect(published).toEqual(['A\nb\n'])
      client.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  test('computes inline when the page cannot construct a Worker', async () => {
    const errors: unknown[] = []
    let constructed = 0
    const client = new LiveDiffWorkerClient({
      createWorker: () => {
        constructed += 1
        throw new Error('SecurityError: Worker blocked')
      },
      syncMaxLines: 0,
      syncMaxBytes: 0,
      onResult: () => {},
      onError: (err) => errors.push(err),
    })
    const doc = setupChain('a\nB\n')
    const inline = client.request('a\nb\n', 'ctor.ts', doc.point, doc.snapshot, doc.bridge)
    expect(inline?.result.hunks).toHaveLength(1)
    expect(client.isPending).toBe(false)
    expect(errors).toHaveLength(1)
    await client.whenSettled()
    const next = doc.applyEdit([{ from: 0, to: 1, text: 'A' }], 'A\nB\n')
    expect(
      client.request('a\nb\n', 'ctor.ts', next.point, next.snapshot, doc.bridge)?.result.hunks,
    ).toHaveLength(1)
    expect(constructed).toBe(1)
    client.dispose()
  })

  test('publishes reply when a logical-only revision advances revision without changing snapshot', async () => {
    const worker = new ControllableMockWorker()
    const published: number[] = []
    const client = new LiveDiffWorkerClient({
      createWorker: () => worker as unknown as Worker,
      syncMaxLines: 0,
      syncMaxBytes: 0,
      onResult: (event) => published.push(event.result.hunks.length),
    })

    const doc = setupChain('a\nb\n')
    client.request('a\nb\n', 'logical.ts', doc.point, doc.snapshot, doc.bridge)
    worker.pending.shift()!.deliver()
    published.length = 0

    const editState = doc.applyEdit([{ from: 2, to: 3, text: 'B' }], 'a\nB\n')
    client.request('a\nb\n', 'logical.ts', editState.point, editState.snapshot, doc.bridge)
    // Logical-only commit advances revision while snapshot stays identical
    const logicalPoint = doc.commitLogicalOnly()
    expect(logicalPoint.revision).toBe(editState.point.revision + 1)

    const settled = client.whenSettled()
    worker.pending.shift()!.deliver()
    await settled

    expect(published).toEqual([1])
    expect(client.currentWorkerAckPoint).toBe(editState.point)
    client.dispose()
  })
})
