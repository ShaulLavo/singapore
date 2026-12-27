import { describe, expect, test, vi } from 'vitest'
import { createDisplayRowsFromLines } from './oracles/displayTransforms'
import { createDocumentTextSnapshot } from '@singapore-editor/core'
import { createFoldMap } from '../src/foldMap'
import { createInlineMap } from '../src/text/inlineMap'
import {
  applyBatchToPieceTable,
  createPieceTableSnapshot,
  type PieceTableEdit,
} from '@singapore-editor/textbuffer'

import {
  DisplayProjection,
  type DisplayProjectionInput,
} from '../src/virtualization/projection/displayProjection'
import {
  inlineLayoutWidth,
  type InlineLayoutBox,
} from '../src/virtualization/projection/inlineLayout'
import type { GlyphAdvances } from '../src/virtualization/projection/glyphAdvances'
import { styledWrapEnds } from '../src/virtualization/projection/wordWrap'
import { RowPixelPrefixes } from '../src/virtualization/proportionalRows'

const fixedFace = (width: number, minimumTabAdvance = 0): GlyphAdvances => ({
  advance: () => width,
  measure: (text) => width * text.length,
  minimumTabAdvance,
})

const inlineBox = (
  start: number,
  end: number,
  glyphs: GlyphAdvances,
  extra = 0,
  widget = false,
): InlineLayoutBox => ({
  start,
  end,
  widget,
  styles: [],
  metrics: { glyphs, leftExtraPx: extra, rightExtraPx: extra },
})

test('wraps by the styled face, including a final box edge that overflows', () => {
  const base = fixedFace(5)
  const rules = { width: 18, words: false, tabSize: 4, advance: base.advance }
  expect(styledWrapEnds('AAB', rules, base, [inlineBox(2, 3, fixedFace(10))], [])).toEqual([2])
  expect(styledWrapEnds('AAB', rules, base, [inlineBox(1, 3, base, 2)], [])).toEqual([2])
  expect(
    inlineLayoutWidth('AB', 0, 2, base, 4, [inlineBox(0, 1, base, 2), inlineBox(1, 2, base, 2)]),
  ).toBe(18)
})

test('keeps shaping inside a run and uses independent widget and row tab origins', () => {
  const base = fixedFace(5, 3)
  const kerned: GlyphAdvances = {
    ...base,
    measure: (text) => 5 * text.length - (text.includes('AV') ? 2 : 0),
  }
  expect(inlineLayoutWidth('AVZ', 0, 3, base, 4, [inlineBox(0, 2, kerned)])).toBe(13)
  expect(inlineLayoutWidth('abcA\t', 0, 5, base, 4, [inlineBox(3, 4, fixedFace(3))])).toBe(40)
  expect(inlineLayoutWidth('XA\t\t', 0, 4, base, 4, [inlineBox(1, 3, fixedFace(3), 0, true)])).toBe(
    20,
  )
})

test('replays a shaped suffix after wrapping and protects widgets across a combining edge', () => {
  const base = fixedFace(5, 3)
  const kerned: GlyphAdvances = {
    ...base,
    measure: (text) => 5 * text.length - (text.includes('AV') ? 2 : 0),
  }
  const rules = { width: 25, words: true, tabSize: 4, advance: base.advance, measure: base.measure }
  const widget = { ...inlineBox(7, 9, fixedFace(7), 0, true), styles: [inlineBox(7, 9, kerned)] }
  expect(styledWrapEnds('AA AVx yz', rules, base, [inlineBox(3, 5, kerned), widget], [])).toEqual([
    3, 7,
  ])
  expect(styledWrapEnds('AA AVx\tY', rules, base, [inlineBox(3, 5, kerned)], [])).toEqual([3])
  const widths = { ...rules, width: 12, words: false }
  const runs = [
    [1, 3],
    [3, 6],
  ] as const
  expect(styledWrapEnds('a\u0301BCDEx', widths, base, [], runs)).toEqual([3, 6])
})

test('a grapheme crossing two adjacent boxes cannot split either one', () => {
  const face = fixedFace(8)
  const rules = {
    width: 10,
    words: false,
    tabSize: 4,
    advance: face.advance,
    measure: face.measure,
  }
  expect(
    styledWrapEnds(
      'a\u0301\u0302Z',
      rules,
      face,
      [],
      [
        [1, 2],
        [2, 4],
      ],
    ),
  ).toEqual([])
})

test('reuses settled pixel checkpoints for previously measured portions of a long row', () => {
  const read = vi.fn((start: number, end: number, origin: number) => origin + 4 * (end - start))
  const index = new RowPixelPrefixes(100_000, read)
  expect(index.before(100_000)).toBe(400_000)
  read.mockClear()
  for (const pixel of [12_000, 200_003, 399_997, 9_002, 30_599]) {
    expect(index.columnAt(pixel, 'before')).toBe(Math.floor(pixel / 4))
    expect(index.columnAt(pixel, 'after')).toBe(Math.ceil(pixel / 4))
  }
  expect(read.mock.calls.length).toBeLessThan(120)
  expect(Math.max(...read.mock.calls.map(([start, end]) => end - start))).toBeLessThanOrEqual(512)
})

test('finds text after a measured widget that is narrower than its label', () => {
  const face = fixedFace(8)
  const text = 'x'.repeat(1_200)
  const boxes = [
    { ...inlineBox(500, 520, face, 0, true), measuredWidth: 100 },
    { ...inlineBox(530, 950, face, 0, true), measuredWidth: 20 },
  ]
  const index = new RowPixelPrefixes(
    text.length,
    (from, to, origin) => inlineLayoutWidth(text, from, to, face, 4, boxes, undefined, origin),
    512,
    (end) => (end === 512 ? 520 : end),
  )
  expect(index.before(1_030)).toBe(4_840)
  expect(index.columnAt(4_839, 'before')).toBe(1_029)
  expect(index.columnAt(4_839, 'after')).toBe(1_030)
})

test('measures the displayed fragment of a widget clipped by a wrap edge', () => {
  const face = fixedFace(8)
  const row = 'x'.repeat(30)
  const opening = { ...inlineBox(10, 60, face, 0, true), measuredWidth: 180 }
  const continuation = { ...inlineBox(-20, 20, face, 0, true), measuredWidth: 180 }

  expect(inlineLayoutWidth(row, 0, 20, face, 4, [opening])).toBe(170)
  expect(inlineLayoutWidth(row, 0, row.length, face, 4, [opening])).toBe(260)
  expect(inlineLayoutWidth(row, 0, 10, face, 4, [continuation])).toBe(90)
  expect(inlineLayoutWidth(row, 0, row.length, face, 4, [continuation])).toBe(260)
})

function input(text: string): DisplayProjectionInput {
  return {
    textSnapshot: createDocumentTextSnapshot(createPieceTableSnapshot(text)),
    foldMap: null,
    inlineMap: null,
    injectedTextRows: [],
    wrapColumn: null,
    tabSize: 4,
  }
}

function oracle(options: DisplayProjectionInput) {
  const snapshot = options.textSnapshot
  const visible: number[] = []
  for (let row = 0; row < snapshot.lineCount; row += 1) {
    if (
      options.foldMap?.ranges.some(
        (range) => row > range.startPoint.row && row <= range.endPoint.row,
      )
    )
      continue
    visible.push(row)
  }
  const end = (row: number) =>
    row + 1 < snapshot.lineCount ? snapshot.lineStart(row + 1) - 1 : snapshot.length
  return createDisplayRowsFromLines({
    visibleLineCount: visible.length,
    bufferRowForVisibleRow: (row) => visible[row]!,
    lineText: (row) => snapshot.readRange(snapshot.lineStart(row), end(row)),
    lineStartOffset: (row) => snapshot.lineStart(row),
    lineEndOffset: end,
    wrapColumn: options.wrapColumn,
    tabSize: options.tabSize,
    injectedTextRows: options.injectedTextRows,
    inlineReplacements: (row) => options.inlineMap?.rowReplacements.get(row) ?? [],
  })
}

function compareWithOracle(projection: DisplayProjection) {
  const expected = oracle({ ...projection.config, textSnapshot: projection.textSnapshot })
  expect(projection.rowCount).toBe(expected.length)
  for (let index = 0; index < expected.length; index += 1) {
    const row = projection.getRow(index)!
    const old = expected[index]!
    expect({ ...row, inlineRow: undefined, measurements: undefined }).toEqual({
      ...old,
      inlineRow: undefined,
      measurements: undefined,
    })
    if (row.source === 'document' && old.source === 'document')
      expect(row.inlineRow?.segments).toEqual(old.inlineRow?.segments)
    expect(projection.getRowMetrics(index)).toMatchObject({
      index,
      source: old.source,
      bufferRow: old.bufferRow,
      startOffset: old.startOffset,
      endOffset: old.endOffset,
      textLength: old.text.length,
    })
  }
}

describe('indexed display projection', () => {
  test.each(['', '\n', 'one\n', 'alpha\nbravo\ncharlie', 'a\tb\tlonger\n\t\tx', '🙂é中אבג\ntext'])(
    'matches eager rows and wrap boundaries for %j',
    (text) => {
      for (const width of [null, 1, 2, 4, 9]) {
        const projection = new DisplayProjection({ ...input(text), wrapColumn: width })
        compareWithOracle(projection)
        projection.dispose()
      }
    },
  )

  test('answers no buffer row for a display row it does not have', () => {
    const projection = new DisplayProjection(input('a\nb'))
    expect(projection.bufferRowForRow(1)).toBe(1)
    expect(projection.bufferRowForRow(2)).toBeNull()
    expect(projection.bufferRowForRow(-1)).toBeNull()
  })

  test('rereads only the edited plain line and preserves previously returned offsets', () => {
    const tree = createPieceTableSnapshot('one\ntwo\nthree\n')
    const before = createDocumentTextSnapshot(tree)
    const projection = new DisplayProjection({ ...input(''), textSnapshot: before })
    const rows = projection.materializeWindow(0, 4)
    const edits = [{ from: 4, to: 4, text: 'extra ' }]
    const after = createDocumentTextSnapshot(applyBatchToPieceTable(tree, edits))
    const reads = vi.spyOn(after, 'readRange')
    projection.update({ before, after, edits })
    const updated = projection.materializeWindow(0, 4)
    expect(reads.mock.calls).toEqual([[4, 13]])
    expect(updated[1]?.text).toBe('extra two')
    expect(rows[2]?.startOffset).toBe(8)
    expect(updated[2]?.startOffset).toBe(14)
    expect(updated[3]?.startOffset).toBe(after.length)
    expect(projection.diagnostics.cachedTextBytes).toBe(34)
    compareWithOracle(projection)
  })

  test('rebinds lazy row reads to the new snapshot even above a single-line edit', () => {
    const tree = createPieceTableSnapshot('z'.repeat(8000) + '\nlast')
    const before = createDocumentTextSnapshot(tree)
    const projection = new DisplayProjection({ ...input(''), textSnapshot: before })
    const line = projection.getRow(0)!
    const edits = [{ from: tree.length - 1, to: tree.length, text: 't!' }]
    const after = createDocumentTextSnapshot(applyBatchToPieceTable(tree, edits))
    const reads = vi.spyOn(after, 'readRange')
    projection.update({ before, after, edits })
    expect(projection.getRow(0)?.text.slice(100, 103)).toBe('zzz')
    expect(reads).toHaveBeenCalledWith(100, 103)
    expect(line.text.slice(100, 103)).toBe('zzz')
  })

  test('combines folds, atomic inline replacements and ordered injected wraps', () => {
    const text = 'a **bold** b\nhidden\nstill hidden\nlast\n'
    const piece = createPieceTableSnapshot(text)
    const projection = new DisplayProjection({
      ...input(text),
      textSnapshot: createDocumentTextSnapshot(piece),
      wrapColumn: 3,
      foldMap: createFoldMap(piece, [
        {
          startIndex: 0,
          endIndex: text.indexOf('last') - 1,
          startLine: 0,
          endLine: 2,
          type: 'test',
        },
      ]),
      inlineMap: createInlineMap(piece, [
        { id: 'open', startIndex: 2, endIndex: 4, text: '' },
        { id: 'close', startIndex: 8, endIndex: 10, text: '' },
        { id: 'hint', startIndex: 2, endIndex: 2, text: 'TYPE', insertion: true },
      ]),
      injectedTextRows: [
        { id: 'after', anchorBufferRow: 0, placement: 'after', text: '\tmore' },
        { id: 'before', anchorBufferRow: 0, placement: 'before', text: 'intro' },
        { id: 'hidden', anchorBufferRow: 1, placement: 'after', text: 'invisible' },
      ],
    })
    compareWithOracle(projection)
    expect(projection.rowForBufferRow(1)).toBe(projection.rowForBufferRow(0))
    expect(projection.nextDocumentRow(-1, 1)).toBe(2)
    expect(
      projection.getRowMetrics(projection.nextDocumentRow(projection.rowCount, -1)!),
    ).toMatchObject({ source: 'document' })
  })

  test('constructs 500k plain lines as one run, bounds distant windows and splices a top edit', () => {
    const piece = createPieceTableSnapshot('line\n'.repeat(500_000))
    const before = createDocumentTextSnapshot(piece)
    const reads = vi.spyOn(before, 'readRange')
    const full = vi.spyOn(before, 'materializeFullText')
    const projection = new DisplayProjection({ ...input(''), textSnapshot: before })
    expect(projection.diagnostics).toMatchObject({
      materializedRows: 0,
      cachedRows: 0,
      indexNodes: 1,
      sourceBytesRead: 0,
    })
    expect(projection.rowForOffset(before.length - 2)).toBe(499_999)
    expect(projection.getRowMetrics(499_999)).toMatchObject({ startOffset: 2_499_995 })
    expect(reads).not.toHaveBeenCalled()
    for (let start = 0; start < 500_000; start += 50_000)
      projection.materializeWindow(start, start + 40)
    expect(projection.diagnostics.cachedRows).toBe(40)
    expect(projection.diagnostics.cachedTextBytes).toBeLessThan(1024 * 1024)
    const edits = [{ from: 1, to: 2, text: 'x\ny' }]
    const after = createDocumentTextSnapshot(applyBatchToPieceTable(piece, edits))
    const afterReads = vi.spyOn(after, 'readRange')
    projection.update({ before, after, edits })
    expect(projection.rowCount).toBe(500_002)
    expect(projection.diagnostics.indexEntriesTouched).toBeLessThan(10)
    expect(projection.diagnostics.indexNodes).toBe(1)
    expect(afterReads).not.toHaveBeenCalled()
    expect(full).not.toHaveBeenCalled()
    expect(projection.getRow(500_000)?.text).toBe('line')
    projection.dispose()
    expect(projection.diagnostics).toMatchObject({
      cachedRows: 0,
      cachedTextBytes: 0,
      indexNodes: 0,
    })
    expect(projection.textSnapshot.length).toBe(0)
  })

  test('splices batched common-coordinate edits without changing untouched wrap summaries', () => {
    let piece = createPieceTableSnapshot('first line\nsecond\nthird long line\nfourth\nlast')
    let snapshot = createDocumentTextSnapshot(piece)
    const projection = new DisplayProjection({
      ...input(''),
      textSnapshot: snapshot,
      wrapColumn: 4,
    })
    const batches: readonly (readonly PieceTableEdit[])[] = [
      [
        { from: 0, to: 0, text: 'hello\n' },
        { from: 26, to: 30, text: 'REPLACED' },
      ],
      [{ from: 1, to: 12, text: 'x' }],
      [
        { from: 0, to: 0, text: '\n' },
        { from: 20, to: 20, text: '\ny\n' },
      ],
    ]
    for (const edits of batches) {
      const nextPiece = applyBatchToPieceTable(piece, edits)
      const after = createDocumentTextSnapshot(nextPiece)
      projection.update({ before: snapshot, after, edits })
      compareWithOracle(projection)
      piece = nextPiece
      snapshot = after
    }
  })

  test.each([
    {
      edits: [
        { from: 2, to: 2, text: 'first\n' },
        { from: 2, to: 2, text: 'second\n' },
        { from: 6, to: 6, text: 'last\n' },
      ],
    },
    {
      edits: [
        { from: 0, to: 2, text: 'head\n' },
        { from: 2, to: 2, text: 'middle\n' },
        { from: 2, to: 4, text: 'next\n' },
      ],
    },
    {
      edits: [
        { from: 0, to: 2, text: '' },
        { from: 2, to: 4, text: 'next\n' },
        { from: 4, to: 4, text: 'middle\n' },
      ],
    },
  ])('maps touching batch boundaries against the committed snapshot: %j', ({ edits }) => {
    const piece = createPieceTableSnapshot('a\nb\nc\nd\nend')
    const before = createDocumentTextSnapshot(piece)
    const after = createDocumentTextSnapshot(applyBatchToPieceTable(piece, edits))
    const projection = new DisplayProjection({ ...input(''), textSnapshot: before, wrapColumn: 3 })

    projection.update({ before, after, edits })

    compareWithOracle(projection)
  })

  test('local wrap edits do not remeasure distant inline or hidden rows', () => {
    const piece = createPieceTableSnapshot('alpha\n**bold**\nhidden\nstill hidden\nomega')
    const before = createDocumentTextSnapshot(piece)
    const projection = new DisplayProjection({
      ...input(''),
      textSnapshot: before,
      wrapColumn: 3,
      inlineMap: createInlineMap(piece, [{ id: 'marker', startIndex: 6, endIndex: 8, text: '' }]),
      foldMap: createFoldMap(piece, [
        { startIndex: 14, endIndex: 34, startLine: 2, endLine: 3, type: 'test' },
      ]),
    })
    const count = projection.diagnostics.summaryLinesMeasured
    const edits = [{ from: 1, to: 2, text: 'LONG\nNEW' }]
    const after = createDocumentTextSnapshot(applyBatchToPieceTable(piece, edits))
    projection.update({ before, after, edits })
    expect(projection.diagnostics.summaryLinesMeasured - count).toBe(2)
    compareWithOracle(projection)
    const revision = projection.revision
    projection.reconfigure(projection.config)
    expect(projection.revision).toBe(revision)
  })

  test('range-backs giant rows and counts the exact wrapped extent', () => {
    const options = input('a'.repeat(200_000) + '\tEND')
    const reads = vi.spyOn(options.textSnapshot, 'readRange')
    const projection = new DisplayProjection(options)
    const row = projection.getRow(0)!
    expect(typeof row.text).toBe('object')
    expect(reads).not.toHaveBeenCalled()
    expect(row.text.slice(199_998, 200_004)).toBe('aa\tEND')
    expect(projection.diagnostics.cachedTextBytes).toBe(0)
    projection.reconfigure({ wrapColumn: 80 })
    expect(projection.rowCount).toBe(2501)
    expect(projection.getRow(projection.rowCount - 1)?.text).toBe('\tEND')
    expect(reads.mock.calls.every(([start, end]) => end - start <= 16384)).toBe(true)
  })
  // Each of the 90 mutations compares every wrapped row with the eager oracle.
  test(
    'keeps AVL ranks and splices correct across deterministic edits and fold toggles',
    { timeout: 20_000 },
    () => {
      let piece = createPieceTableSnapshot('alpha\tbeta\nplain text\n'.repeat(140))
      let snapshot = createDocumentTextSnapshot(piece)
      const projection = new DisplayProjection({
        ...input(''),
        textSnapshot: snapshot,
        wrapColumn: 5,
      })
      let seed = 31
      for (let step = 0; step < 90; step += 1) {
        seed = (seed * 1664525 + 1013904223) >>> 0
        const from = seed % (snapshot.length + 1)
        const to = Math.min(snapshot.length, from + (step % 7))
        const edits = [{ from, to, text: ['x', '\nnew\n', '', '\t'][step % 4]! }]
        const next = applyBatchToPieceTable(piece, edits)
        const after = createDocumentTextSnapshot(next)
        projection.update({ before: snapshot, after, edits })
        if (step % 9 === 0)
          projection.reconfigure({
            foldMap: createFoldMap(next, [
              {
                startIndex: after.lineStart(10),
                endIndex: after.lineStart(20),
                startLine: 10,
                endLine: 20,
                type: 'test',
              },
            ]),
          })
        if (step % 9 === 4) projection.reconfigure({ foldMap: null })
        compareWithOracle(projection)
        piece = next
        snapshot = after
      }
    },
  )

  test('edits inside an unchanged fold do not remeasure visible wrapping', () => {
    const piece = createPieceTableSnapshot('header\ninside one\ninside two\ntail')
    const before = createDocumentTextSnapshot(piece)
    const projection = new DisplayProjection({
      ...input(''),
      textSnapshot: before,
      wrapColumn: 3,
      foldMap: createFoldMap(piece, [
        {
          startIndex: 0,
          endIndex: before.lineStart(2) + 4,
          startLine: 0,
          endLine: 2,
          type: 'test',
        },
      ]),
    })
    const measured = projection.diagnostics.summaryLinesMeasured
    const edits = [{ from: 9, to: 11, text: 'changed\ninside' }]
    const after = createDocumentTextSnapshot(applyBatchToPieceTable(piece, edits))
    projection.update({ before, after, edits })
    expect(projection.diagnostics.summaryLinesMeasured).toBe(measured)
    compareWithOracle(projection)
  })

  test('measures giant inline replacements without joining source or projected lines', () => {
    const piece = createPieceTableSnapshot('a'.repeat(100_000))
    const snapshot = createDocumentTextSnapshot(piece)
    const reads = vi.spyOn(snapshot, 'readRange')
    const projection = new DisplayProjection({
      ...input(''),
      textSnapshot: snapshot,
      inlineMap: createInlineMap(piece, [
        { id: 'middle', startIndex: 50_000, endIndex: 50_005, text: 'TYPE' },
      ]),
    })
    const row = projection.getRow(0)!
    expect(row.text.length).toBe(99_999)
    expect(projection.getRowMeasurements(0)?.length).toBe(99_999)
    expect(reads).not.toHaveBeenCalled()
    expect(projection.getLineText(0).slice(49_998, 50_006)).toBe('aaTYPEaa')
    expect(reads.mock.calls.every(([start, end]) => end - start <= 8)).toBe(true)
  })
  test('bounds retained bytes independently of row count during explicit distant queries', () => {
    const projection = new DisplayProjection(input(('x'.repeat(3000) + '\n').repeat(400)))
    for (let row = 0; row < 400; row += 1) projection.getRow(row)
    expect(projection.diagnostics.cachedRows).toBeLessThan(256)
    expect(projection.diagnostics.cachedTextBytes).toBeLessThanOrEqual(1024 * 1024)
    projection.retainWindow(399, 400)
    expect(projection.diagnostics.cachedRows).toBe(1)
    projection.retainWindow(0, 0)
    expect(projection.diagnostics.cachedTextBytes).toBe(0)
  })

  test('resolves wrap edge bias without reading text or selecting injected rows', () => {
    const options = input('abcdefgh\nz')
    const reads = vi.spyOn(options.textSnapshot, 'readRange')
    const projection = new DisplayProjection({
      ...options,
      wrapColumn: 4,
      injectedTextRows: [
        { id: 'intro', anchorBufferRow: 0, placement: 'before', text: 'long hint' },
      ],
    })
    reads.mockClear()
    expect(projection.rowForOffset(0)).toBe(3)
    expect(projection.rowForOffset(4, 'before')).toBe(3)
    expect(projection.rowForOffset(4, 'nearest')).toBe(3)
    expect(projection.rowForOffset(4, 'after')).toBe(4)
    expect(projection.rowForBufferRow(1)).toBe(5)
    expect(reads).not.toHaveBeenCalled()
  })
  test('matches caret row affinity when inline insertions and replacements cross wraps', () => {
    const piece = createPieceTableSnapshot('abcd')
    const cases = [
      [{ id: 'hint', startIndex: 0, endIndex: 0, text: 'TYPE', insertion: true }],
      [{ id: 'replace', startIndex: 0, endIndex: 2, text: 'LONGREPLACEMENT' }],
      [{ id: 'hide', startIndex: 1, endIndex: 3, text: '' }],
    ]
    for (const specs of cases) {
      const options = {
        ...input(''),
        textSnapshot: createDocumentTextSnapshot(piece),
        wrapColumn: 3,
        inlineMap: createInlineMap(piece, specs),
      }
      const projection = new DisplayProjection(options)
      const expected = oracle(options)
      for (let offset = 0; offset <= piece.length; offset += 1) {
        const first = expected.find(
          (row) =>
            row.source === 'document' && row.startOffset <= offset && row.endOffset >= offset,
        )!
        const following = expected.slice(first.index + 1).find((row) => row.source === 'document')
        const after =
          first.endOffset === offset && following?.startOffset === offset
            ? following.index
            : first.index
        expect(projection.rowForOffset(offset, 'before')).toBe(first.index)
        expect(projection.rowForOffset(offset, 'nearest')).toBe(first.index)
        expect(projection.rowForOffset(offset, 'after')).toBe(after)
      }
    }
  })
})

test('rewraps only a styled source row when its measured font changes', () => {
  const base = { ...input('abcdefgh\nabcdefgh'), wrapColumn: 8 }
  const glyphs = { advance: () => 2 }
  const styled = { width: 8, advance: () => 2, glyphs }
  const options = { ...base, rowWrapAdvances: new Map([[0, styled]]) }
  const projection = new DisplayProjection(options)
  const rows = () =>
    Array.from({ length: projection.rowCount }, (_, index) => projection.getRow(index)!.text)
  expect(rows()).toEqual(['abcd', 'efgh', 'abcdefgh'])
  projection.reconfigure({
    ...options,
    rowWrapAdvances: new Map([[0, { width: 8, advance: () => 4, glyphs: { advance: () => 4 } }]]),
  })
  expect(rows()).toEqual(['ab', 'cd', 'ef', 'gh', 'abcdefgh'])
  projection.reconfigure({ ...base, rowWrapAdvances: undefined })
  expect(rows()).toEqual(['abcdefgh', 'abcdefgh'])
})
