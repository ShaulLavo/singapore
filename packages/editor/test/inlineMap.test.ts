import { describe, expect, it, vi } from 'vitest'

import {
  applyBatchToPieceTable,
  createPieceTableSnapshot,
  deleteFromPieceTable,
  insertIntoPieceTable,
  createDocumentTextSnapshot,
} from '@singapore-editor/core'
import {
  bufferPointToInlinePoint,
  createInlineMap,
  type InlineMap,
  type InlineReplacementSpec,
  inlineCandidateRows,
  inlinePointToBufferPoint,
  inlineReplacementsForBufferRow,
  inlineRowForBufferRow,
  inlineRowsAffectedByReveal,
  inlineSpecsAfterRewrite,
  revealInlineMap,
  skipHiddenInlineMarkers,
  updateInlineMapForEdit,
} from '../src/text/inlineMap'

const BOLD_LINE = 'a **bold** b\n'

const boldSpecs = (): InlineReplacementSpec[] => [
  { id: 'open', startIndex: 2, endIndex: 4, text: '', kind: 'marker', groupId: 'bold' },
  { id: 'close', startIndex: 8, endIndex: 10, text: '', kind: 'marker', groupId: 'bold' },
]

describe('source-backed inline style', () => {
  const style: InlineReplacementSpec = {
    id: 'style',
    startIndex: 4,
    endIndex: 8,
    text: 'ignored',
    passthrough: true,
    className: 'bold',
    wrap: 'text',
    reveal: 'never',
  }

  it('carries an interior edit, right edge insert, and split line with no copied source', () => {
    const BEFORE = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(BEFORE, boldSpecs().concat(style))
    const project = (edits: Parameters<typeof applyBatchToPieceTable>[1]) => {
      const after = applyBatchToPieceTable(BEFORE, edits)
      const text = createDocumentTextSnapshot(after)
      const specs = inlineSpecsAfterRewrite(map, createDocumentTextSnapshot(BEFORE), after, text)
      const carried = createInlineMap(after, specs)
      const styled = carried.ranges.filter((range) => range.passthrough)
      expect(styled.every((range) => range.text === '')).toBe(true)
      return styled.map((range) => text.readRange(range.startOffset, range.endOffset))
    }
    expect(project([{ from: 5, to: 6, text: 'E' }])).toEqual(['bEld'])
    expect(project([{ from: 8, to: 8, text: 'er' }])).toEqual(['bolder'])
    expect(project([{ from: 6, to: 6, text: '\n' }])).toEqual(['bo', 'ld'])
    expect(project([{ from: 4, to: 8, text: '' }])).toEqual([])
  })

  it('splits a style around insertions and maps the styled characters one to one', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(
      snapshot,
      boldSpecs().concat(style, {
        id: 'hint',
        startIndex: 6,
        endIndex: 6,
        text: '!',
        insertion: true,
      }),
    )
    const row = inlineRowForBufferRow(map, 0, BOLD_LINE.trimEnd())
    expect(row.text).toBe('a bo!ld b')
    expect(
      row.segments
        .filter((s) => s.passthrough)
        .map((s) => [s.sourceStartColumn, s.sourceEndColumn]),
    ).toEqual([
      [4, 6],
      [6, 8],
    ])
    expect(bufferPointToInlinePoint(row, { row: 0, column: 7 }).column).toBe(6)
  })

  it('invalidates paint when live source is edited inside a style span', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs().concat(style))
    const edit = { from: 5, to: 6, text: 'E' }
    const after = applyBatchToPieceTable(snapshot, [edit])
    const update = updateInlineMapForEdit(map, edit, after)
    expect(update.invalidations).toContainEqual(
      expect.objectContaining({ reason: 'replacement-changed' }),
    )
    expect(inlineRowForBufferRow(update.map, 0, 'a **bEld** b').text).toBe('a bEld b')
  })

  it('skips adjacent hidden delimiters and keeps ordinary reveal markers reachable', () => {
    const snapshot = createPieceTableSnapshot('a***b***')
    const map = createInlineMap(snapshot, [
      { id: 'first', startIndex: 1, endIndex: 2, text: '', reveal: 'never' },
      { id: 'second', startIndex: 2, endIndex: 4, text: '', reveal: 'never' },
      { id: 'closing', startIndex: 5, endIndex: 8, text: '' },
    ])
    expect(skipHiddenInlineMarkers(map, 1, 'forward')).toBe(4)
    expect(skipHiddenInlineMarkers(map, 4, 'backward')).toBe(1)
    expect(skipHiddenInlineMarkers(map, 5, 'forward')).toBe(5)
  })
})

describe('inline candidate arbitration', () => {
  it('settles multiline groups atomically and propagates a reveal across conflicting groups', () => {
    const snapshot = createPieceTableSnapshot('abcdef\nghijkl\nmnopqr\nstuvwx\n')
    const map = createInlineMap(snapshot, [
      { id: 'winner', startIndex: 0, endIndex: 2, text: 'X', priority: 10 },
      {
        id: 'a1',
        groupId: 'a',
        startIndex: 1,
        endIndex: 3,
        text: '',
        priority: 5,
        reveal: 'never',
      },
      {
        id: 'a2',
        groupId: 'a',
        startIndex: 7,
        endIndex: 9,
        text: '',
        priority: 5,
        reveal: 'never',
      },
      { id: 'b1', groupId: 'b', startIndex: 8, endIndex: 10, text: '', reveal: 'never' },
      { id: 'b2', groupId: 'b', startIndex: 14, endIndex: 16, text: '', reveal: 'never' },
      { id: 'elsewhere', startIndex: 21, endIndex: 23, text: '', reveal: 'never' },
    ])
    expect(map.ranges.map((range) => range.id)).toEqual(['winner', 'b1', 'b2', 'elsewhere'])
    expect(revealInlineMap(map, [{ start: 19, end: 19 }])).toBe(map)
    const revealed = revealInlineMap(map, [{ start: 0, end: 0 }])
    expect(revealed.ranges.map((range) => range.id)).toEqual(['a1', 'a2', 'elsewhere'])
    expect(Array.from(inlineRowsAffectedByReveal(map, revealed) ?? [])).toEqual([0, 1, 2])
    expect(inlineReplacementsForBufferRow(revealed, 3)).toBe(inlineReplacementsForBufferRow(map, 3))
  })

  it('indexes candidate rows without building reveal targets eagerly and reuses them on reveal', () => {
    const snapshot = createPieceTableSnapshot('abcdef\nghijkl\nmnopqr\nstuvwx\n')
    const built = createInlineMap(snapshot, [
      {
        id: 'winner',
        startIndex: 0,
        endIndex: 2,
        text: 'X',
        priority: 10,
        revealRange: { start: 0, end: 6 },
      },
      {
        id: 'a1',
        groupId: 'a',
        startIndex: 1,
        endIndex: 3,
        text: '',
        priority: 5,
        reveal: 'never',
      },
      {
        id: 'a2',
        groupId: 'a',
        startIndex: 7,
        endIndex: 9,
        text: '',
        priority: 5,
        reveal: 'never',
      },
      {
        id: 'style',
        startIndex: 14,
        endIndex: 18,
        text: '',
        passthrough: true,
        className: 'bold',
        reveal: 'never',
      },
      { id: 'elsewhere', startIndex: 21, endIndex: 23, text: '', reveal: 'never' },
    ])
    let revealReads = 0
    let styleStartPointReads = 0
    const observedCandidates = built.candidates.map((range) => {
      const { startPoint, groupId, reveal, revealRange, ...rest } = range
      return {
        ...rest,
        get startPoint() {
          if (range.id === 'style') styleStartPointReads += 1
          return startPoint
        },
        get groupId() {
          revealReads += 1
          return groupId
        },
        get reveal() {
          revealReads += 1
          return reveal
        },
        get revealRange() {
          revealReads += 1
          return revealRange
        },
      }
    })
    const mapped = new Map(
      built.candidates.map((range, index) => [range, observedCandidates[index]!]),
    )
    const observed: InlineMap = {
      snapshot: built.snapshot,
      candidates: observedCandidates,
      ranges: built.ranges.map((range) => mapped.get(range) ?? range),
      rowReplacements: built.rowReplacements,
    }

    expect(observed.rowReplacements.has(1)).toBe(false)
    expect(Array.from(inlineCandidateRows(observed))).toEqual([0, 1, 2, 3])
    expect(revealReads).toBe(0)
    expect(styleStartPointReads).toBe(1)

    expect(Array.from(inlineCandidateRows(observed))).toEqual([0, 1, 2, 3])
    expect(revealReads).toBe(0)
    expect(styleStartPointReads).toBe(1)

    const revealed = revealInlineMap(observed, [{ start: 0, end: 0 }])
    expect(revealReads).toBeGreaterThan(0)
    expect(styleStartPointReads).toBe(1)
    expect(Array.from(inlineRowsAffectedByReveal(observed, revealed) ?? [])).toEqual([0, 1])
    expect(Array.from(inlineCandidateRows(revealed))).toEqual([0, 1, 2, 3])
    expect(inlineReplacementsForBufferRow(revealed, 2)).toBe(
      inlineReplacementsForBufferRow(observed, 2),
    )
    expect(inlineReplacementsForBufferRow(revealed, 3)).toBe(
      inlineReplacementsForBufferRow(observed, 3),
    )
    expect(revealed.ranges.map((range) => range.id)).toEqual(['a1', 'a2', 'style', 'elsewhere'])
    expect(revealInlineMap(observed, [{ start: 21, end: 21 }])).toBe(observed)
  })
})

describe('inlineSpecsAfterRewrite', () => {
  it('moves the replacements of a line that a rewrite put back elsewhere', () => {
    const text = 'plain\na **bold** b\n'
    const before = createPieceTableSnapshot(text)
    const map = createInlineMap(
      before,
      boldSpecs().map((spec) => ({
        ...spec,
        startIndex: spec.startIndex + 6,
        endIndex: spec.endIndex + 6,
      })),
    )
    // Moving the bold line up rewrites both lines in one edit.
    const after = applyBatchToPieceTable(before, [
      { from: 0, to: text.length, text: 'a **bold** b\nplain\n' },
    ])

    const specs = inlineSpecsAfterRewrite(
      map,
      createDocumentTextSnapshot(before),
      after,
      createDocumentTextSnapshot(after),
    )

    expect(specs.map((spec) => [spec.id, spec.startIndex, spec.endIndex])).toEqual([
      ['open', 2, 4],
      ['close', 8, 10],
    ])
  })

  it('drops a group whose hidden markup the edit typed into', () => {
    const before = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(before, boldSpecs())
    // `x` lands between the two `*` of the opening marker.
    const after = applyBatchToPieceTable(before, [{ from: 3, to: 3, text: 'x' }])

    const specs = inlineSpecsAfterRewrite(
      map,
      createDocumentTextSnapshot(before),
      after,
      createDocumentTextSnapshot(after),
    )

    expect(specs).toEqual([])
  })

  describe('delimiter runs', () => {
    const carriedIds = (
      source: string,
      specs: readonly InlineReplacementSpec[],
      edits: Parameters<typeof applyBatchToPieceTable>[1],
    ) => {
      const before = createPieceTableSnapshot(source)
      const after = applyBatchToPieceTable(before, edits)
      return inlineSpecsAfterRewrite(
        createInlineMap(before, specs),
        createDocumentTextSnapshot(before),
        after,
        createDocumentTextSnapshot(after),
      ).map((spec) => spec.id)
    }
    const fence = (name: string, open: number, close: number, length: number) =>
      [open, close].map((startIndex, index): InlineReplacementSpec => ({
        id: `${name}-${index}`,
        startIndex,
        endIndex: startIndex + length,
        text: '',
        groupId: name,
        delimiter: true,
      }))
    const bold = fence('bold', 2, 8, 2)

    it.each([
      ['before the opening fence', 2],
      ['inside the opening fence', 3],
      ['after the opening fence', 4],
      ['before the closing fence', 8],
      ['after the closing fence', 10],
    ])('drops the group when the fence character is typed %s', (_, at) => {
      expect(carriedIds(BOLD_LINE, bold, [{ from: at, to: at, text: '*' }])).toEqual([])
    })

    it.each([
      ['before the opening fence', 2],
      ['after the opening fence', 4],
      ['before the closing fence', 8],
      ['after the closing fence', 10],
    ])('carries the group when another character is typed %s', (_, at) => {
      expect(carriedIds(BOLD_LINE, bold, [{ from: at, to: at, text: '_' }])).toEqual([
        'bold-0',
        'bold-1',
      ])
    })

    it('drops only the constructs whose fences share the changed run', () => {
      const source = '***a*** *b*\n'
      const nested = fence('em', 0, 6, 1).concat(fence('strong', 1, 4, 2))
      const specs = nested.concat(fence('other', 8, 10, 1))

      expect(carriedIds(source, specs, [])).toHaveLength(6)
      expect(carriedIds(source, specs, [{ from: 7, to: 7, text: '*' }])).toEqual([
        'other-0',
        'other-1',
      ])
      expect(carriedIds(source, specs, [{ from: 4, to: 5, text: '' }])).toEqual([
        'other-0',
        'other-1',
      ])
    })

    it('measures a run longer than one read', () => {
      const stars = '*'.repeat(100)
      const specs = fence('inner', 98, 101, 2)
      const at = (offset: number) => [{ from: offset, to: offset, text: '*' }]
      expect(carriedIds(`${stars}a${stars}b*c`, specs, at(203))).toHaveLength(2)
      expect(carriedIds(`${stars}a${stars}b*c`, specs, at(201))).toEqual([])
      expect(carriedIds(`${stars}a${stars}b*c`, specs, at(0))).toEqual([])
    })

    it('drops a split marker even if its first character still belongs to a run of the old length', () => {
      const edits = [
        { from: 0, to: 0, text: '``' },
        { from: 1, to: 2, text: 'x' },
      ]
      expect(carriedIds('```a```', fence('code', 0, 4, 3), edits)).toEqual([])
    })

    it('compares the literal source when a supplied marker is not a run', () => {
      const source = 'ab text cd'
      const markers = fence('mixed', 0, 8, 2)
      expect(carriedIds(source, markers, [{ from: 4, to: 4, text: 'x' }])).toHaveLength(2)
    })

    it('reads a shared run once regardless of how many nested markers use it', () => {
      const count = 256
      const stars = '*'.repeat(count)
      const before = createPieceTableSnapshot(stars + 'a' + stars)
      const next = insertIntoPieceTable(before, count, 'b')
      const source = createDocumentTextSnapshot(before)
      const text = createDocumentTextSnapshot(next)
      const read = vi.spyOn(text, 'readRange')
      const markers = Array.from({ length: count }, (_, i) =>
        fence(String(i), i, count * 2 - i, 1),
      ).flat()
      const carry = (specs: readonly InlineReplacementSpec[]) =>
        inlineSpecsAfterRewrite(createInlineMap(before, specs), source, next, text)
      expect(carry(markers.slice(0, 2))).toHaveLength(2)
      const readsForOnePair = read.mock.calls.length
      read.mockClear()
      expect(carry(markers)).toHaveLength(markers.length)
      expect(read.mock.calls.length).toBe(readsForOnePair)
    })

    it('moves with its line and leaves replacements that are not delimiters alone', () => {
      const moved = [{ from: 0, to: BOLD_LINE.length, text: `x\n${BOLD_LINE}` }]
      expect(carriedIds(BOLD_LINE, bold, moved)).toEqual(['bold-0', 'bold-1'])
      expect(carriedIds(BOLD_LINE, boldSpecs(), [{ from: 10, to: 10, text: '*' }])).toEqual([
        'open',
        'close',
      ])
    })
  })

  it('keeps a group whole when one of its lines moves and the other changes', () => {
    // One group across two lines: `[one` opens on the first, `](url)` closes on the second.
    const text = '[one\ntwo](url)\n[one\ntwo](url)\n'
    const before = createPieceTableSnapshot(text)
    const map = createInlineMap(before, [
      { id: 'open', startIndex: 0, endIndex: 1, text: '', kind: 'marker', groupId: 'link' },
      { id: 'close', startIndex: 8, endIndex: 14, text: '', kind: 'marker', groupId: 'link' },
    ])
    // The first link's destination changes in the same edit that rewrites its first line.
    const after = applyBatchToPieceTable(before, [{ from: 0, to: 15, text: '[one\ntwo](other)' }])

    const specs = inlineSpecsAfterRewrite(
      map,
      createDocumentTextSnapshot(before),
      after,
      createDocumentTextSnapshot(after),
    )

    expect(specs).toEqual([])
  })

  it('moves a two-line group with its lines when they move together', () => {
    const text = 'x\n[one\ntwo](url)\n'
    const before = createPieceTableSnapshot(text)
    const map = createInlineMap(before, [
      { id: 'open', startIndex: 2, endIndex: 3, text: '', kind: 'marker', groupId: 'link' },
      { id: 'close', startIndex: 10, endIndex: 16, text: '', kind: 'marker', groupId: 'link' },
    ])
    const after = applyBatchToPieceTable(before, [
      { from: 0, to: text.length, text: '[one\ntwo](url)\nx\n' },
    ])

    const specs = inlineSpecsAfterRewrite(
      map,
      createDocumentTextSnapshot(before),
      after,
      createDocumentTextSnapshot(after),
    )

    expect(specs.map((spec) => [spec.id, spec.startIndex, spec.endIndex])).toEqual([
      ['open', 0, 1],
      ['close', 8, 14],
    ])
  })

  it('drops a group whose phantom text the edit took away', () => {
    const before = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(
      before,
      boldSpecs().concat([
        { id: 'tip', startIndex: 6, endIndex: 6, text: '!', insertion: true, groupId: 'bold' },
      ]),
    )
    const after = applyBatchToPieceTable(before, [{ from: 5, to: 7, text: 'X' }])

    const specs = inlineSpecsAfterRewrite(
      map,
      createDocumentTextSnapshot(before),
      after,
      createDocumentTextSnapshot(after),
    )

    expect(specs).toEqual([])
  })

  it('drops the replacements of a line the edit changed', () => {
    const before = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(before, boldSpecs())
    const after = applyBatchToPieceTable(before, [
      { from: 0, to: BOLD_LINE.length, text: 'a **bolder** b\n' },
    ])

    const specs = inlineSpecsAfterRewrite(
      map,
      createDocumentTextSnapshot(before),
      after,
      createDocumentTextSnapshot(after),
    )

    expect(specs).toEqual([])
  })
})

describe('InlineMap', () => {
  it('anchors specs to single-line source spans', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())

    expect(map.ranges.map((range) => [range.id, range.startOffset, range.endOffset])).toEqual([
      ['open', 2, 4],
      ['close', 8, 10],
    ])
    expect(map.ranges[0]!.startPoint).toEqual({ row: 0, column: 2 })
    expect(map.ranges[0]!.endPoint).toEqual({ row: 0, column: 4 })
  })

  it('projects a row into display text with the markers hidden', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())
    const row = inlineRowForBufferRow(map, 0, 'a **bold** b')

    expect(row.text).toBe('a bold b')
  })

  it('drops specs that span more than one line', () => {
    const snapshot = createPieceTableSnapshot('one\ntwo\n')
    const map = createInlineMap(snapshot, [
      { id: 'across', startIndex: 2, endIndex: 6, text: '' },
      { id: 'inline', startIndex: 0, endIndex: 2, text: '' },
    ])

    expect(map.ranges.map((range) => range.id)).toEqual(['inline'])
  })

  it('drops replacements nested inside an earlier replacement', () => {
    const snapshot = createPieceTableSnapshot('abcdef\n')
    const map = createInlineMap(snapshot, [
      { id: 'outer', startIndex: 0, endIndex: 6, text: 'X' },
      { id: 'inner', startIndex: 2, endIndex: 4, text: 'Y' },
    ])

    expect(map.ranges.map((range) => range.id)).toEqual(['outer'])
  })

  it('indexes replacements by their buffer row', () => {
    const snapshot = createPieceTableSnapshot('a **b** c\nplain\n# head\n')
    const map = createInlineMap(snapshot, [
      { id: 'open', startIndex: 2, endIndex: 4, text: '' },
      { id: 'close', startIndex: 5, endIndex: 7, text: '' },
      { id: 'hash', startIndex: 16, endIndex: 18, text: '' },
    ])

    expect(inlineReplacementsForBufferRow(map, 0).map((item) => item.id)).toEqual(['open', 'close'])
    expect(inlineReplacementsForBufferRow(map, 1)).toEqual([])
    expect(inlineReplacementsForBufferRow(map, 2).map((item) => item.id)).toEqual(['hash'])
  })
})

describe('InlineMap anchoring', () => {
  it('shifts replacements for edits earlier in the line', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())
    const next = insertIntoPieceTable(snapshot, 0, 'xx')
    const updated = updateInlineMapForEdit(map, { from: 0, to: 0, text: 'xx' }, next)

    expect(updated.map.ranges.map((range) => [range.startOffset, range.endOffset])).toEqual([
      [4, 6],
      [10, 12],
    ])
  })

  it('keeps text typed at a marker edge outside the marker', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())

    const beforeOpen = insertIntoPieceTable(snapshot, 2, 'z')
    const afterOpenEdit = updateInlineMapForEdit(map, { from: 2, to: 2, text: 'z' }, beforeOpen)
    expect(afterOpenEdit.map.ranges[0]!.startOffset).toBe(3)

    const afterClose = insertIntoPieceTable(snapshot, 10, 'z')
    const afterCloseEdit = updateInlineMapForEdit(map, { from: 10, to: 10, text: 'z' }, afterClose)
    expect(afterCloseEdit.map.ranges[1]!.endOffset).toBe(10)
  })

  it('drops the whole group when a member is deleted', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())
    const next = deleteFromPieceTable(snapshot, 2, 2)
    const updated = updateInlineMapForEdit(map, { from: 2, to: 4, text: '' }, next)

    expect(updated.map.ranges).toEqual([])
    expect(updated.invalidations.map((item) => item.reason)).toContain('replacement-dropped')
  })
})

describe('InlineMap invalidation', () => {
  it('absorbs edits made wholly inside a hidden span', () => {
    const snapshot = createPieceTableSnapshot('a ***bold*** b\n')
    const map = createInlineMap(snapshot, [
      { id: 'open', startIndex: 2, endIndex: 5, text: '' },
      { id: 'close', startIndex: 9, endIndex: 12, text: '' },
    ])
    const next = insertIntoPieceTable(snapshot, 3, '*')
    const updated = updateInlineMapForEdit(map, { from: 3, to: 3, text: '*' }, next)

    expect(updated.invalidations).toEqual([])
  })

  it('reports a row-granular external edit outside every replacement', () => {
    const snapshot = createPieceTableSnapshot('a **b** c\nsecond\n')
    const map = createInlineMap(snapshot, [{ id: 'open', startIndex: 2, endIndex: 4, text: '' }])
    const next = insertIntoPieceTable(snapshot, 12, 'x')
    const updated = updateInlineMapForEdit(map, { from: 12, to: 12, text: 'x' }, next)

    expect(updated.invalidations).toEqual([
      {
        start: { row: 1, column: 0 },
        end: { row: 2, column: 0 },
        lineCountDelta: 0,
        reason: 'external-edit',
      },
    ])
  })

  it('carries the row delta of a newline insertion', () => {
    const snapshot = createPieceTableSnapshot('a **b** c\n')
    const map = createInlineMap(snapshot, [{ id: 'open', startIndex: 2, endIndex: 4, text: '' }])
    const next = insertIntoPieceTable(snapshot, 9, '\nmore')
    const updated = updateInlineMapForEdit(map, { from: 9, to: 9, text: '\nmore' }, next)

    expect(updated.invalidations.at(-1)?.lineCountDelta).toBe(1)
  })

  it('never reports a row delta for its own replacement invalidations', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())
    const next = applyBatchToPieceTable(snapshot, [{ from: 4, to: 8, text: 'STRONG' }])
    const updated = updateInlineMapForEdit(map, { from: 4, to: 8, text: 'STRONG' }, next)

    for (const invalidation of updated.invalidations) {
      if (invalidation.reason === 'external-edit') continue
      expect(invalidation.lineCountDelta).toBe(0)
    }
  })
})

describe('InlineMap reveal', () => {
  it('reveals every replacement in a touched group', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())
    const revealed = revealInlineMap(map, [{ start: 5, end: 5 }])

    expect(revealed.ranges).toEqual([])
    expect(inlineRowForBufferRow(revealed, 0, 'a **bold** b').text).toBe('a **bold** b')
  })

  it('leaves untouched constructs hidden', () => {
    const snapshot = createPieceTableSnapshot('a **b** and _i_ c\n')
    const map = createInlineMap(snapshot, [
      { id: 'bold-open', startIndex: 2, endIndex: 4, text: '', groupId: 'bold' },
      { id: 'bold-close', startIndex: 5, endIndex: 7, text: '', groupId: 'bold' },
      { id: 'em-open', startIndex: 12, endIndex: 13, text: '', groupId: 'em' },
      { id: 'em-close', startIndex: 14, endIndex: 15, text: '', groupId: 'em' },
    ])
    const revealed = revealInlineMap(map, [{ start: 6, end: 6 }])

    expect(revealed.ranges.map((range) => range.id)).toEqual(['em-open', 'em-close'])
  })

  it('reveals a construct when the caret sits on either edge', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())

    expect(revealInlineMap(map, [{ start: 2, end: 2 }]).ranges).toEqual([])
    expect(revealInlineMap(map, [{ start: 10, end: 10 }]).ranges).toEqual([])
    expect(revealInlineMap(map, [{ start: 12, end: 12 }]).ranges).toHaveLength(2)
  })

  it('keeps a construct that reveals from inside hidden while the caret is on its edge', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(
      snapshot,
      boldSpecs().map((spec) => ({ ...spec, reveal: 'inside' as const })),
    )

    expect(revealInlineMap(map, [{ start: 2, end: 2 }]).ranges).toHaveLength(2)
    expect(revealInlineMap(map, [{ start: 10, end: 10 }]).ranges).toHaveLength(2)
    expect(revealInlineMap(map, [{ start: 5, end: 5 }]).ranges).toEqual([])
    expect(revealInlineMap(map, [{ start: 0, end: 4 }]).ranges).toEqual([])
  })

  it('never reveals a replacement that asked not to be', () => {
    const snapshot = createPieceTableSnapshot('see @src/a.ts now\n')
    const map = createInlineMap(snapshot, [
      { id: 'chip', startIndex: 4, endIndex: 13, text: 'a.ts', reveal: 'never' },
    ])

    expect(revealInlineMap(map, [{ start: 13, end: 13 }])).toBe(map)
    expect(revealInlineMap(map, [{ start: 0, end: 17 }])).toBe(map)
  })
})

describe('InlineMap insertions', () => {
  const CALL_LINE = 'foo(1)\n'
  const hint = (): InlineReplacementSpec => ({
    id: 'hint',
    startIndex: 4,
    endIndex: 4,
    text: 'arg:',
    insertion: true,
  })

  it('anchors phantom text to a point the document never holds', () => {
    const snapshot = createPieceTableSnapshot(CALL_LINE)
    const map = createInlineMap(snapshot, [hint()])

    expect(map.ranges.map((range) => [range.startOffset, range.endOffset])).toEqual([[4, 4]])
    expect(inlineRowForBufferRow(map, 0, 'foo(1)').text).toBe('foo(arg:1)')
  })

  it('drops an empty span no spec asked for, and a spec that asked with a span', () => {
    const snapshot = createPieceTableSnapshot(CALL_LINE)
    const specs: InlineReplacementSpec[] = [
      { id: 'bare', startIndex: 4, endIndex: 4, text: 'x' },
      { id: 'contradiction', startIndex: 4, endIndex: 5, text: 'x', insertion: true },
    ]

    expect(createInlineMap(snapshot, specs).ranges).toEqual([])
  })

  it('keeps an insertion collapsed when text is typed at its point', () => {
    const snapshot = createPieceTableSnapshot(CALL_LINE)
    const map = createInlineMap(snapshot, [hint()])
    const next = insertIntoPieceTable(snapshot, 4, 'z')
    const updated = updateInlineMapForEdit(map, { from: 4, to: 4, text: 'z' }, next)

    expect(updated.map.ranges.map((range) => [range.startOffset, range.endOffset])).toEqual([
      [4, 4],
    ])
    expect(inlineRowForBufferRow(updated.map, 0, 'foo(z1)').text).toBe('foo(arg:z1)')
  })

  it('stacks insertions sharing a point instead of deduplicating them', () => {
    const snapshot = createPieceTableSnapshot(CALL_LINE)
    const map = createInlineMap(snapshot, [
      { ...hint(), id: 'b-hint' },
      { ...hint(), id: 'a-pad', text: ' ' },
    ])

    expect(map.ranges.map((range) => range.id)).toEqual(['a-pad', 'b-hint'])
    expect(inlineRowForBufferRow(map, 0, 'foo(1)').text).toBe('foo( arg:1)')
  })

  it('hands per-run styling and cursor stops down to the row segment', () => {
    const snapshot = createPieceTableSnapshot(CALL_LINE)
    const map = createInlineMap(snapshot, [
      { ...hint(), className: 'editor-inlay-hint', cursorStops: 'right' },
    ])
    const segment = inlineRowForBufferRow(map, 0, 'foo(1)').segments[1]

    expect(segment?.className).toBe('editor-inlay-hint')
    expect(segment?.cursorStops).toBe('right')
  })

  it('keeps an insertion hung off the opening edge of a hidden marker', () => {
    const text = '**bold** tail\n'
    const map = createInlineMap(createPieceTableSnapshot(text), [
      { id: 'open', startIndex: 0, endIndex: 2, text: '', groupId: 'bold' },
      { id: 'close', startIndex: 6, endIndex: 8, text: '', groupId: 'bold' },
      { id: 'ghost', startIndex: 6, endIndex: 6, text: 'SUGGEST', insertion: true },
    ])

    expect(map.ranges.map((range) => range.id)).toEqual(['open', 'ghost', 'close'])
    expect(inlineRowForBufferRow(map, 0, '**bold** tail').text).toBe('boldSUGGEST tail')
  })

  it('drops an insertion that lands inside a substitution', () => {
    const snapshot = createPieceTableSnapshot(CALL_LINE)
    const map = createInlineMap(snapshot, [
      { id: 'call', startIndex: 0, endIndex: 6, text: 'call' },
      { ...hint(), id: 'inside' },
    ])

    expect(map.ranges.map((range) => range.id)).toEqual(['call'])
  })
})

describe('InlineMap insertion reveal', () => {
  it('leaves the map alone when a caret reaches phantom text', () => {
    const snapshot = createPieceTableSnapshot('foo(1)\n')
    const map = createInlineMap(snapshot, [
      { id: 'hint', startIndex: 4, endIndex: 4, text: 'arg:', insertion: true },
    ])

    expect(revealInlineMap(map, [{ start: 4, end: 4 }])).toBe(map)
  })

  it('leaves the construct a phantom decorates hidden when only the phantom is touched', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(
      snapshot,
      boldSpecs().concat([
        { id: 'hint', startIndex: 12, endIndex: 12, text: '?', insertion: true, groupId: 'bold' },
      ]),
    )

    expect(revealInlineMap(map, [{ start: 12, end: 12 }]).ranges.map((range) => range.id)).toEqual([
      'open',
      'close',
      'hint',
    ])
  })

  it('keeps phantom text a revealed group would otherwise take with it', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(
      snapshot,
      boldSpecs().concat([
        { id: 'hint', startIndex: 5, endIndex: 5, text: '?', insertion: true, groupId: 'bold' },
      ]),
    )

    expect(revealInlineMap(map, [{ start: 2, end: 2 }]).ranges.map((range) => range.id)).toEqual([
      'hint',
    ])
  })
})

describe('InlinePoint conversion', () => {
  it('collapses both sides of a hidden marker onto one display column', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())
    const row = inlineRowForBufferRow(map, 0, 'a **bold** b')

    expect(bufferPointToInlinePoint(row, { row: 0, column: 2 })).toEqual({ row: 0, column: 2 })
    expect(bufferPointToInlinePoint(row, { row: 0, column: 4 })).toEqual({ row: 0, column: 2 })
    expect(bufferPointToInlinePoint(row, { row: 0, column: 8 })).toEqual({ row: 0, column: 6 })
    expect(bufferPointToInlinePoint(row, { row: 0, column: 10 })).toEqual({ row: 0, column: 6 })
  })

  it('resolves an ambiguous display column by motion bias', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())
    const row = inlineRowForBufferRow(map, 0, 'a **bold** b')
    const atOpenMarker = { row: 0, column: 2 } as never

    expect(inlinePointToBufferPoint(row, atOpenMarker, 'before')).toEqual({ row: 0, column: 2 })
    expect(inlinePointToBufferPoint(row, atOpenMarker, 'after')).toEqual({ row: 0, column: 4 })
    expect(inlinePointToBufferPoint(row, atOpenMarker)).toEqual({ row: 0, column: 2 })
  })

  it('round-trips display columns through source space', () => {
    const snapshot = createPieceTableSnapshot(BOLD_LINE)
    const map = createInlineMap(snapshot, boldSpecs())
    const row = inlineRowForBufferRow(map, 0, 'a **bold** b')

    for (let column = 0; column <= row.text.length; column += 1) {
      const point = { row: 0, column } as never
      const source = inlinePointToBufferPoint(row, point)
      expect(bufferPointToInlinePoint(row, source)).toEqual({ row: 0, column })
    }
  })

  it('leaves the row untouched because the layer only rewrites columns', () => {
    const snapshot = createPieceTableSnapshot(`x\n${BOLD_LINE}`)
    const map = createInlineMap(snapshot, [
      { id: 'open', startIndex: 4, endIndex: 6, text: '' },
      { id: 'close', startIndex: 10, endIndex: 12, text: '' },
    ])
    const row = inlineRowForBufferRow(map, 1, 'a **bold** b')

    expect(bufferPointToInlinePoint(row, { row: 1, column: 6 }).row).toBe(1)
  })
})

describe('explicit construct reveal ranges', () => {
  it('reveals a leading marker when a caret enters the construct body', () => {
    const snapshot = createPieceTableSnapshot('# heading\n')
    const map = createInlineMap(snapshot, [
      { id: 'heading', startIndex: 0, endIndex: 2, text: '', revealRange: { start: 0, end: 9 } },
    ])
    expect(revealInlineMap(map, [{ start: 5, end: 5 }]).ranges).toEqual([])
  })

  it('keeps reveal ranges anchored across source edits', () => {
    const snapshot = createPieceTableSnapshot('before\n# heading\n')
    const map = createInlineMap(snapshot, [
      { id: 'heading', startIndex: 7, endIndex: 9, text: '', revealRange: { start: 7, end: 16 } },
    ])
    const next = insertIntoPieceTable(snapshot, 0, 'prefix\n')
    const updated = updateInlineMapForEdit(map, { from: 0, to: 0, text: 'prefix\n' }, next)
    expect(revealInlineMap(updated.map, [{ start: 20, end: 20 }]).ranges).toEqual([])
    expect(revealInlineMap(updated.map, [{ start: 1, end: 1 }]).ranges).toHaveLength(1)
  })
})
