import {
  createEmptySyntaxResult,
  createPieceTableSnapshot,
  createStringTextSnapshot,
  EditorTokenStore,
  type EditorSyntaxResult,
  type EditorSyntaxRuntime,
  type TextReadSnapshot,
} from '@singapore-editor/core'
import { createEditorStructuralOperation } from '@singapore-editor/core/internals'
import {
  createEditorSyntaxController,
  createInlineMap,
  Editor,
  inlineReplacementsForBufferRow,
  inlineRowForBufferRow,
  setHighlightRegistry,
  type EditorInlineReplacementContext,
  type EditorPlugin,
  type EditorRowPresentation,
  type EditorViewSnapshot,
  type EditorVisibleRowSnapshot,
  type VirtualizedTextRowDecoration,
} from '@singapore-editor/dom'
import { init, MarkdownDocument } from 'tree-sitter-md'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createTestLineStartsView,
  createTestViewContributionContext,
} from '../../editor/src/public/testing'
import { getTestTextView } from '../../editor/test/testTextView'
import {
  headingContribution,
  headingDecorations,
  markdownHeadings,
  type MarkdownHeadings,
} from '../src/headings'
import { createMarkdownPlugin, reconfigureMarkdownPlugin } from '../src/index'
import { markdownInlineReplacements } from '../src/replacements'

beforeAll(() => init())

type SnapshotCounters = {
  lineAt: number
  lineRange: number
  readRange: number
}

function parseMarkdown(text: string): NonNullable<EditorInlineReplacementContext['records']> {
  const doc = new MarkdownDocument({ frontmatter: true })
  try {
    doc.setText(text)
    return {
      languageId: 'markdown',
      data: doc.decorations(0, text.length),
      linkTargets: doc.linkTargets(0, text.length),
    }
  } finally {
    doc.dispose()
  }
}

function createCountedSnapshot(text: string): {
  readonly snapshot: TextReadSnapshot
  readonly counts: SnapshotCounters
} {
  const base = createStringTextSnapshot(text)
  const counts: SnapshotCounters = { lineAt: 0, lineRange: 0, readRange: 0 }
  const snapshot: TextReadSnapshot = {
    get length() {
      return base.length
    },
    get lineCount() {
      return base.lineCount
    },
    lineStart: (line) => base.lineStart(line),
    lineRange: (line) => {
      counts.lineRange += 1
      return base.lineRange(line)
    },
    lineAt: (offset) => {
      counts.lineAt += 1
      return base.lineAt(offset)
    },
    forEachTextChunk: (visit) => base.forEachTextChunk(visit),
    readRange: (start, end) => {
      counts.readRange += 1
      return base.readRange(start, end)
    },
  }
  return { snapshot, counts }
}

function createInlineReplacementContext(
  textSnapshot: TextReadSnapshot,
  records: NonNullable<EditorInlineReplacementContext['records']>,
  recordsRange: EditorInlineReplacementContext['recordsRange'] | null = {
    start: 0,
    end: textSnapshot.length,
  },
): EditorInlineReplacementContext {
  return {
    languageId: 'markdown',
    textSnapshot,
    captures: [],
    selections: [],
    records,
    recordsRange: recordsRange ?? undefined,
    registerKeymapNode: () => ({ dispose: () => undefined }),
  }
}

function createVisibleRow(bufferRow: number, index = bufferRow): EditorVisibleRowSnapshot {
  return {
    index,
    bufferRow,
    source: 'document',
    kind: 'text',
    firstWrapSegment: true,
    primaryText: true,
    top: index * 20,
    height: 20,
    leftSpacerWidth: 0,
    contentCursorLine: false,
    gutterNumberCursorLine: false,
    gutterCursorLineBackgroundLaneIds: [],
    mountedPaintSupport: 'replayable',
    startOffset: 0,
    endOffset: 0,
    text: '',
    chunks: [],
    foldMarker: null,
  }
}

function createViewSnapshot(
  textSnapshot: TextReadSnapshot,
  options: {
    readonly baseInlineMapVersion?: number
    readonly visibleRows?: readonly EditorVisibleRowSnapshot[]
  } = {},
): EditorViewSnapshot {
  return {
    baseInlineMapVersion: options.baseInlineMapVersion ?? 0,
    documentId: 'headings-test.md',
    languageId: 'markdown',
    textSnapshot,
    lineStartsView: createTestLineStartsView(textSnapshot),
    textVersion: 1,
    initialHighlightStatus: 'painted',
    syntaxStatus: 'ready',
    paintLayers: [],
    documentSyncPoint: {
      revision: 1,
      segment: Object.freeze({}) as EditorViewSnapshot['documentSyncPoint']['segment'],
      textVersion: 1,
    },
    changesSinceDocumentSyncPoint: () => null,
    lineStarts: [0],
    tokens: EditorTokenStore.empty(),
    brackets: [],
    selections: [
      { anchorOffset: 0, headOffset: 0, startOffset: 0, endOffset: 0, affinity: 'after' },
    ],
    metrics: { rowHeight: 20, characterWidth: 8 },
    lineCount: textSnapshot.lineCount,
    contentWidth: 640,
    totalHeight: textSnapshot.lineCount * 20,
    gutterWidth: 0,
    gutterLayout: { leadingInset: 0, fixedWidth: 0, lanes: [] },
    tabSize: 2,
    foldMarkers: [],
    visibleRows: options.visibleRows ?? [],
    viewport: {
      scrollRow: 0,
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: textSnapshot.lineCount * 20,
      scrollWidth: 640,
      clientHeight: 240,
      clientWidth: 640,
      visibleRange: { start: 0, end: Math.min(textSnapshot.lineCount, 12) },
    },
    toVisibleSnapshot() {
      return null
    },
  }
}

function countSetHasCalls<T>(run: () => T): { readonly result: T; readonly setHasCalls: number } {
  const originalHas = Set.prototype.has
  let setHasCalls = 0
  Set.prototype.has = function (...args: Parameters<typeof originalHas>) {
    setHasCalls += 1
    return originalHas.apply(this, args)
  }
  try {
    const result = run()
    return { result, setHasCalls }
  } finally {
    Set.prototype.has = originalHas
  }
}

function createBaseRowProjector(
  source: string,
  records: NonNullable<EditorInlineReplacementContext['records']>,
): {
  readonly read: (row: number) => string | null
  readonly calls: () => number
} {
  const textSnapshot = createStringTextSnapshot(source)
  const specs = markdownInlineReplacements(textSnapshot, records.data, {
    linkTargets: records.linkTargets,
  })
  const inlineMap = createInlineMap(createPieceTableSnapshot(source), specs)
  let baseRowCalls = 0
  return {
    read: (row) => {
      baseRowCalls += 1
      if (row < 0 || row >= textSnapshot.lineCount) return null
      if (inlineReplacementsForBufferRow(inlineMap, row).length === 0) return null
      const { start, end } = textSnapshot.lineRange(row)
      return inlineRowForBufferRow(inlineMap, row, textSnapshot.readRange(start, end)).text
    },
    calls: () => baseRowCalls,
  }
}

function markdownSyntaxSession(): EditorSyntaxRuntime {
  const doc = new MarkdownDocument({ frontmatter: true })
  let result = createEmptySyntaxResult()
  const parse = (text: string): EditorSyntaxResult => {
    doc.setText(text)
    result = {
      ...createEmptySyntaxResult(),
      records: {
        languageId: 'markdown',
        data: doc.decorations(0, text.length),
        linkTargets: doc.linkTargets(0, text.length),
      },
    }
    return result
  }
  return {
    foldingSupport: 'supported',
    analyze: async (read) => parse(read.text.readRange(0, read.text.length)),
    getResult: () => result,
    getTokens: () => [],
    getSnapshotVersion: () => 0,
    dispose: () => doc.dispose(),
  }
}

const markdownSyntaxPlugin: EditorPlugin = {
  activate: (context) =>
    context.registerSyntaxProvider(
      {
        operation: createEditorStructuralOperation(() => markdownSyntaxSession()),
      },
      createEditorSyntaxController,
    ),
}

const highlights = new Map<string, Highlight>()
class MockHighlight extends Set<Range> {}

afterEach(() => {
  highlights.clear()
  setHighlightRegistry(undefined)
  Reflect.deleteProperty(globalThis, 'Highlight')
})

describe('markdown headings complexity and contract', () => {
  it('scales linearly on 8,000 identical headings alongside non-heading replacements', () => {
    const headingCount = 8_000
    const lines: string[] = []
    for (let index = 0; index < headingCount; index += 1) {
      lines.push('# Repeat')
      lines.push('**bold** and [docs](https://example.com) and `code`')
    }
    const source = lines.join('\n')
    const records = parseMarkdown(source)
    const { snapshot, counts } = createCountedSnapshot(source)
    const headings = markdownHeadings(createInlineReplacementContext(snapshot, records))

    expect(headings.spans).toHaveLength(headingCount)
    expect(counts.readRange).toBe(0)
    expect(counts.lineAt).toBeLessThanOrEqual(headingCount * 2)

    const projector = createBaseRowProjector(source, records)
    const decorationUpdates: (MarkdownHeadings | null)[] = []
    const context = createTestViewContributionContext({
      getBaseInlineRowText: projector.read,
      getSyntaxCaptures: () => [],
    })
    const contribution = headingContribution(
      context,
      () => headings,
      (next) => decorationUpdates.push(next),
    )

    const viewSnapshot = createViewSnapshot(snapshot, { baseInlineMapVersion: 1 })
    const { setHasCalls } = countSetHasCalls(() => contribution.update!(viewSnapshot, 'content'))

    expect(projector.calls()).toBe(headingCount)
    expect(counts.readRange).toBe(0)
    expect(setHasCalls).toBe(headingCount)
    expect(decorationUpdates).toEqual([headings])

    const captured = contribution.captureDocumentHeadings!(snapshot)
    expect(captured?.size).toBe(headingCount)
    expect(captured?.get(0)).toEqual({ level: 1, name: 'Repeat', id: 'repeat' })
    expect(captured?.get(2)).toEqual({ level: 1, name: 'Repeat', id: 'repeat-1' })
    expect(captured?.get((headingCount - 1) * 2)).toEqual({
      level: 1,
      name: 'Repeat',
      id: `repeat-${headingCount - 1}`,
    })
    expect(new Set(Array.from(captured!.values(), (heading) => heading.id)).size).toBe(headingCount)

    // Subsequent viewport/reveal updates with unchanged headings and baseInlineMapVersion stay O(1).
    const { setHasCalls: cachedSetHasCalls } = countSetHasCalls(() => {
      contribution.update!(viewSnapshot, 'viewport')
      contribution.update!(viewSnapshot, 'layout')
    })
    expect(projector.calls()).toBe(headingCount)
    expect(cachedSetHasCalls).toBe(0)
    expect(decorationUpdates).toHaveLength(1)

    contribution.dispose?.()
  })

  it('resolves duplicate and pre-existing slug collisions in linear probes across collision orders', () => {
    const half = 2_000
    const preExistingSource = Array.from({ length: half }, (_, index) => `# Topic ${index + 1}`)
      .concat(Array.from({ length: half }, () => '# Topic'))
      .join('\n')
    const preExistingRecords = parseMarkdown(preExistingSource)
    const preExistingSnapshot = createStringTextSnapshot(preExistingSource)
    const preExistingHeadings = markdownHeadings(
      createInlineReplacementContext(preExistingSnapshot, preExistingRecords),
    )
    const preExistingProjector = createBaseRowProjector(preExistingSource, preExistingRecords)
    const preExistingContribution = headingContribution(
      createTestViewContributionContext({
        getBaseInlineRowText: preExistingProjector.read,
        getSyntaxCaptures: () => [],
      }),
      () => preExistingHeadings,
      () => undefined,
    )

    const total = half * 2
    const { setHasCalls: forwardHasCalls } = countSetHasCalls(() =>
      preExistingContribution.update!(
        createViewSnapshot(preExistingSnapshot, { baseInlineMapVersion: 1 }),
        'content',
      ),
    )

    expect(preExistingProjector.calls()).toBe(total)
    expect(forwardHasCalls).toBeLessThan(total * 2)
    const forwardRows = preExistingContribution.captureDocumentHeadings!(preExistingSnapshot)!
    expect(forwardRows.size).toBe(total)
    expect(forwardRows.get(0)?.id).toBe('topic-1')
    expect(forwardRows.get(half - 1)?.id).toBe(`topic-${half}`)
    expect(forwardRows.get(half)?.id).toBe('topic')
    expect(forwardRows.get(half + 1)?.id).toBe(`topic-${half + 1}`)
    expect(forwardRows.get(total - 1)?.id).toBe(`topic-${total - 1}`)
    expect(new Set(Array.from(forwardRows.values(), (heading) => heading.id)).size).toBe(total)
    preExistingContribution.dispose?.()

    const reverseSource = Array.from({ length: half }, () => '# Topic')
      .concat(Array.from({ length: half }, (_, index) => `# Topic ${index + 1}`))
      .join('\n')
    const reverseRecords = parseMarkdown(reverseSource)
    const reverseSnapshot = createStringTextSnapshot(reverseSource)
    const reverseHeadings = markdownHeadings(
      createInlineReplacementContext(reverseSnapshot, reverseRecords),
    )
    const reverseProjector = createBaseRowProjector(reverseSource, reverseRecords)
    const reverseContribution = headingContribution(
      createTestViewContributionContext({
        getBaseInlineRowText: reverseProjector.read,
        getSyntaxCaptures: () => [],
      }),
      () => reverseHeadings,
      () => undefined,
    )

    const { setHasCalls: reverseHasCalls } = countSetHasCalls(() =>
      reverseContribution.update!(
        createViewSnapshot(reverseSnapshot, { baseInlineMapVersion: 1 }),
        'content',
      ),
    )

    expect(reverseProjector.calls()).toBe(total)
    expect(reverseHasCalls).toBeLessThan(total * 2)
    const reverseRows = reverseContribution.captureDocumentHeadings!(reverseSnapshot)!
    expect(reverseRows.get(0)?.id).toBe('topic')
    expect(reverseRows.get(1)?.id).toBe('topic-1')
    expect(reverseRows.get(half - 1)?.id).toBe(`topic-${half - 1}`)
    expect(reverseRows.get(half)?.id).toBe('topic-1-1')
    expect(reverseRows.get(total - 2)?.id).toBe(`topic-${half - 1}-1`)
    expect(reverseRows.get(total - 1)?.id).toBe(`topic-${half}`)
    expect(new Set(Array.from(reverseRows.values(), (heading) => heading.id)).size).toBe(total)
    reverseContribution.dispose?.()

    const nestedSource = [
      '# a-1-1',
      '# a',
      '# a',
      '# a-1',
      '# a-1',
      '# !!!',
      '# Heading',
      '# Heading',
    ].join('\n')
    const nestedRecords = parseMarkdown(nestedSource)
    const nestedSnapshot = createStringTextSnapshot(nestedSource)
    const nestedHeadings = markdownHeadings(
      createInlineReplacementContext(nestedSnapshot, nestedRecords),
    )
    const nestedProjector = createBaseRowProjector(nestedSource, nestedRecords)
    const nestedContribution = headingContribution(
      createTestViewContributionContext({
        getBaseInlineRowText: nestedProjector.read,
        getSyntaxCaptures: () => [],
      }),
      () => nestedHeadings,
      () => undefined,
    )
    nestedContribution.update!(
      createViewSnapshot(nestedSnapshot, { baseInlineMapVersion: 1 }),
      'content',
    )
    const nestedIds = Array.from(
      nestedContribution.captureDocumentHeadings!(nestedSnapshot)!.values(),
      (heading) => heading.id,
    )
    expect(nestedIds).toEqual([
      'a-1-1',
      'a',
      'a-1',
      'a-1-2',
      'a-1-3',
      'heading',
      'heading-1',
      'heading-2',
    ])
    nestedContribution.dispose?.()
  })

  it('caches equivalent heading spans across reparses so subsequent viewport updates do not rescan', () => {
    const count = 1_000
    const source = Array.from({ length: count }, (_, index) => `# H${index}`).join('\n')
    const firstSnapshot = createStringTextSnapshot(source)
    const secondSnapshot = createStringTextSnapshot(source)
    let secondSpanReads = 0
    const firstSpans = Array.from({ length: count }, (_, index) => ({
      startRow: index,
      endRow: index,
      level: 1,
    }))
    const secondSpans = Array.from({ length: count }, (_, index) => ({
      get startRow() {
        secondSpanReads += 1
        return index
      },
      endRow: index,
      level: 1,
    }))
    let current: MarkdownHeadings = { source: firstSnapshot, spans: firstSpans, complete: true }
    const decorationUpdates: (MarkdownHeadings | null)[] = []
    const contribution = headingContribution(
      createTestViewContributionContext({
        getBaseInlineRowText: (row) => `H${row}`,
        getSyntaxCaptures: () => [],
      }),
      () => current,
      (next) => decorationUpdates.push(next),
    )

    contribution.update!(createViewSnapshot(firstSnapshot, { baseInlineMapVersion: 1 }), 'content')
    expect(decorationUpdates).toHaveLength(1)

    current = { source: secondSnapshot, spans: secondSpans, complete: true }
    const secondView = createViewSnapshot(secondSnapshot, { baseInlineMapVersion: 2 })
    contribution.update!(secondView, 'content')
    expect(decorationUpdates).toHaveLength(1)
    const readsAfterReparse = secondSpanReads

    for (let scroll = 0; scroll < 50; scroll += 1) {
      contribution.update!(secondView, 'viewport')
    }
    expect(decorationUpdates).toHaveLength(1)
    expect(secondSpanReads).toBe(readsAfterReparse)

    contribution.dispose?.()
  })

  it('preserves source-snapshot freshness, syntax gating, and metric row decorations', () => {
    const source = '# One\nFirst\nSecond\n======\n###### Six'
    const records = parseMarkdown(source)
    const snapshot = createStringTextSnapshot(source)
    const headings = markdownHeadings(createInlineReplacementContext(snapshot, records))

    const decorations = headingDecorations(headings)
    const expectedH1: VirtualizedTextRowDecoration = {
      className: 'editor-markdown-heading editor-markdown-heading-1',
      affectsMetrics: true,
      snapshotStyle: 'typography',
    }
    const expectedH6: VirtualizedTextRowDecoration = {
      className: 'editor-markdown-heading editor-markdown-heading-6',
      affectsMetrics: true,
      snapshotStyle: 'typography',
    }
    expect(decorations.get(0)).toEqual(expectedH1)
    expect(decorations.get(1)).toEqual(expectedH1)
    expect(decorations.get(2)).toEqual(expectedH1)
    expect(decorations.get(3)).toEqual(expectedH1)
    expect(decorations.get(4)).toEqual(expectedH6)
    expect(headingDecorations(null).size).toBe(0)

    const rowElement = document.createElement('div')
    const abortController = new AbortController()
    const presentation: EditorRowPresentation = {
      element: rowElement,
      signal: abortController.signal,
      dispose: () => undefined,
    }
    const projector = createBaseRowProjector(source, records)
    let captures: readonly [] | null = []
    const decorationHistory: (MarkdownHeadings | null)[] = []
    const contribution = headingContribution(
      createTestViewContributionContext({
        getBaseInlineRowText: projector.read,
        getSyntaxCaptures: () => captures,
        getRowPresentation: (index) => (index === 0 ? presentation : null),
      }),
      () => headings,
      (next) => decorationHistory.push(next),
    )

    const visibleRows = [createVisibleRow(0, 0)]
    contribution.update!(
      createViewSnapshot(snapshot, { baseInlineMapVersion: 1, visibleRows }),
      'content',
    )
    expect(rowElement.id).toBe('one')
    expect(rowElement.getAttribute('role')).toBe('heading')
    expect(rowElement.getAttribute('aria-level')).toBe('1')
    expect(rowElement.getAttribute('aria-label')).toBe('One')
    expect(contribution.captureDocumentHeadings!(snapshot)?.get(1)).toEqual({
      level: 1,
      name: 'First Second',
      id: 'first-second',
    })

    // Unparsed edit produces a new textSnapshot: stale headings must clear immediately.
    const editedSnapshot = createStringTextSnapshot(`\n${source}`)
    contribution.update!(
      createViewSnapshot(editedSnapshot, { baseInlineMapVersion: 1, visibleRows }),
      'content',
    )
    expect(rowElement.hasAttribute('id')).toBe(false)
    expect(rowElement.hasAttribute('role')).toBe(false)
    expect(rowElement.hasAttribute('aria-level')).toBe(false)
    expect(rowElement.hasAttribute('aria-label')).toBe(false)
    expect(contribution.captureDocumentHeadings!(snapshot)).toBeNull()
    expect(decorationHistory.at(-1)).toBeNull()

    // Re-applying with matching snapshot restores semantics; clearing captures clears them again.
    contribution.update!(
      createViewSnapshot(snapshot, { baseInlineMapVersion: 1, visibleRows }),
      'tokens',
    )
    expect(rowElement.id).toBe('one')
    captures = null
    contribution.update!(
      createViewSnapshot(snapshot, { baseInlineMapVersion: 1, visibleRows }),
      'tokens',
    )
    expect(rowElement.hasAttribute('id')).toBe(false)
    expect(decorationHistory.at(-1)).toBeNull()

    captures = []
    contribution.update!(
      createViewSnapshot(snapshot, { baseInlineMapVersion: 1, visibleRows }),
      'tokens',
    )
    expect(rowElement.id).toBe('one')
    contribution.dispose?.()
    expect(rowElement.hasAttribute('id')).toBe(false)
    expect(contribution.captureDocumentHeadings!(snapshot)).toBeNull()
  })

  it('preserves winning rendered text, reveal-stable ARIA IDs, and metric decorations in Editor', async () => {
    // @ts-expect-error happy-dom does not provide Highlight.
    globalThis.Highlight = MockHighlight
    setHighlightRegistry({
      set: (name: string, highlight: Highlight) => highlights.set(name, highlight),
      delete: (name: string) => highlights.delete(name),
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const mentionPlugin: EditorPlugin = {
      name: 'test-mention-chip',
      activate: (context) =>
        context.registerInlineReplacementProvider(
          ({ textSnapshot }) => {
            const text = textSnapshot.readRange(0, textSnapshot.length)
            const specs = []
            const needle = '@src/App.tsx'
            let index = text.indexOf(needle)
            while (index !== -1) {
              specs.push({
                id: `mention:${index}`,
                startIndex: index,
                endIndex: index + needle.length,
                text: '@App.tsx',
                atomic: true,
                reveal: 'never' as const,
              })
              index = text.indexOf(needle, index + needle.length)
            }
            return specs
          },
          { trigger: 'edit', priority: 10 },
        ),
    }

    const markdown = createMarkdownPlugin({ mode: 'reveal' })
    const editor = new Editor(container, {
      plugins: [markdownSyntaxPlugin, mentionPlugin, markdown],
    })
    getTestTextView(editor).setScrollMetrics(0, 240, 640)

    try {
      const source = [
        '# [**bold**](https://example.com) tail',
        '## Review @src/App.tsx',
        '## Review @src/App.tsx',
        'plain',
      ].join('\n')
      editor.setText(source, { languageId: 'markdown' })
      editor.setSelection(source.length)
      await vi.waitFor(() => expect(editor.getState().syntaxStatus).toBe('ready'))

      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-editor-virtual-row]'))
      expect(rows[0]?.getAttribute('role')).toBe('heading')
      expect(rows[0]?.getAttribute('aria-level')).toBe('1')
      expect(rows[0]?.getAttribute('aria-label')).toBe('bold tail')
      expect(rows[0]?.id).toBe('bold-tail')
      expect(rows[0]?.classList.contains('editor-markdown-heading')).toBe(true)
      expect(rows[0]?.classList.contains('editor-markdown-heading-1')).toBe(true)

      expect(rows[1]?.getAttribute('aria-level')).toBe('2')
      expect(rows[1]?.getAttribute('aria-label')).toBe('Review @App.tsx')
      expect(rows[1]?.id).toBe('review-apptsx')
      expect(rows[1]?.classList.contains('editor-markdown-heading-2')).toBe(true)

      expect(rows[2]?.getAttribute('aria-label')).toBe('Review @App.tsx')
      expect(rows[2]?.id).toBe('review-apptsx-1')

      // Moving the caret onto the heading reveals raw Markdown while keeping ID, label, and class stable.
      editor.setSelection(1)
      expect(rows[0]?.textContent).toMatch(/^# /)
      expect(rows[0]?.id).toBe('bold-tail')
      expect(rows[0]?.getAttribute('aria-label')).toBe('bold tail')
      expect(rows[0]?.getAttribute('aria-level')).toBe('1')
      expect(rows[0]?.getAttribute('role')).toBe('heading')
      expect(rows[0]?.classList.contains('editor-markdown-heading-1')).toBe(true)

      // Switching to source mode clears heading ARIA semantics and row decorations.
      expect(reconfigureMarkdownPlugin(markdown, { mode: 'source' })).toBe(true)
      expect(container.querySelector('[role="heading"]')).toBeNull()
      expect(
        container.querySelector('[data-editor-virtual-row].editor-markdown-heading'),
      ).toBeNull()
    } finally {
      editor.dispose()
      container.remove()
    }
  })

  it('reports document paint ready only when Markdown records cover the entire source', () => {
    const source = '# First\n\nparagraph text\n\n# Second'
    const records = parseMarkdown(source)
    const snapshot = createStringTextSnapshot(source)
    const projector = createBaseRowProjector(source, records)
    let headings: MarkdownHeadings | null = markdownHeadings(
      createInlineReplacementContext(snapshot, records, { start: 0, end: 12 }),
    )
    const contribution = headingContribution(
      createTestViewContributionContext({
        getBaseInlineRowText: projector.read,
        getSyntaxCaptures: () => [],
      }),
      () => headings,
      () => undefined,
    )

    const visibleRows = [createVisibleRow(0, 0)]
    contribution.update!(
      createViewSnapshot(snapshot, { baseInlineMapVersion: 1, visibleRows }),
      'tokens',
    )
    expect(headings.complete).toBe(false)
    expect(contribution.isDocumentPaintReady?.(snapshot, 'markdown')).toBe(false)
    expect(contribution.captureDocumentHeadings?.(snapshot)).toBeNull()
    expect(contribution.isDocumentPaintReady?.(snapshot, 'typescript')).toBe(true)
    expect(contribution.isDocumentPaintReady?.(snapshot, null)).toBe(true)

    headings = markdownHeadings(createInlineReplacementContext(snapshot, records, null))
    contribution.update!(
      createViewSnapshot(snapshot, { baseInlineMapVersion: 2, visibleRows }),
      'tokens',
    )
    expect(headings.complete).toBe(false)
    expect(contribution.isDocumentPaintReady?.(snapshot, 'markdown')).toBe(false)

    headings = markdownHeadings(
      createInlineReplacementContext(snapshot, records, { start: 0, end: snapshot.length }),
    )
    contribution.update!(
      createViewSnapshot(snapshot, { baseInlineMapVersion: 3, visibleRows }),
      'tokens',
    )
    expect(headings.complete).toBe(true)
    expect(contribution.isDocumentPaintReady?.(snapshot, 'markdown')).toBe(true)
    expect(contribution.captureDocumentHeadings?.(snapshot)?.get(4)).toEqual({
      level: 1,
      name: 'Second',
      id: 'second',
    })
  })
})
