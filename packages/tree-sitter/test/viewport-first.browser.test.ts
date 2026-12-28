import { afterEach, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { createFoldingPlugin, Editor } from '@singapore-editor/dom'
import {
  toEditorTokenStore,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
} from '@singapore-editor/core'
import {
  createTreeSitterLanguagePlugin,
  createTreeSitterSyntaxProvider,
  createTreeSitterWorkerOwner,
} from '../src/index'
import { SOURCE_PART_UNITS } from '../src/treeSitter/sourceTransfer'
import { TreeSitterWorkerClient } from '../src/treeSitter/workerClient'
import { TREE_SITTER_BOOTSTRAP_UNITS } from '../src/treeSitter/source'
import { createWorkerClient, disposeWorkerClients } from './factories/workerClient'
import { TreeSitterLanguageRegistry } from '../src/treeSitter/registry'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '../../tree-sitter-languages/src/catalog.generated'
import { createTreeDocument, disposeTreeDocuments } from './factories/document'
import { disposeTreeSources } from './factories/source'

afterEach(async () => {
  disposeTreeDocuments()
  disposeTreeSources()
  await disposeWorkerClients()
})

function document(
  text: string,
  languageId = 'typescript',
  syntaxMode: 'full' | 'range' = 'range',
  backend = createWorkerClient(),
) {
  const registry = new TreeSitterLanguageRegistry()
  for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS)
    registry.registerLanguage(contribution)
  return createTreeDocument({
    documentId: 'viewport-first',
    languageId,
    languageResolver: registry,
    backend,
    syntaxMode,
    text,
  })
}

it('admits only the prefix before the first query and publishes bounded provisional tokens', async () => {
  const client = createWorkerClient()
  const doc = document(
    'const answer: number = 42;\n'.repeat(400_000),
    'typescript',
    'range',
    client,
  )
  const admitted = await doc.run()
  expect(admitted.projection.analysis?.kind).toBe('partial')
  expect((await client.inspectRetention())?.source.sourceUnits).toBe(TREE_SITTER_BOOTSTRAP_UNITS)
  const point = doc.buffer.getDocumentSyncPoint()
  expect(admitted.projection.source?.point).toMatchObject({
    revision: point.revision,
    textVersion: point.textVersion,
  })
  expect(admitted.projection.source?.point.segment).toEqual(expect.any(String))
  const preview = await doc.runtime.queryRange({ startIndex: 0, endIndex: 1024 })
  expect(preview.projection.analysis?.kind).toBe('partial')
  expect(preview.projection.source).toEqual(admitted.projection.source)
  expect(preview.projection.analysis?.coveredRange.endIndex).toBeLessThanOrEqual(65_536)
  expect(preview.captures.length).toBeGreaterThan(0)
  expect(preview.folds).toEqual([])
  expect(preview.errors).toEqual([])
  expect(preview.brackets).toEqual([])
})

it('publishes the complete source for later queries beyond the opening prefix', async () => {
  const client = createWorkerClient()
  const head = 'const start = 0;\n' + ' '.repeat(SOURCE_PART_UNITS)
  const text = head + '\nconst finish = 1;'
  const doc = document(text, 'typescript', 'range', client)
  await doc.run()
  const tail = await doc.runtime.queryRange({ startIndex: head.length, endIndex: text.length })
  expect(tail.projection.analysis?.kind).toBe('full')
  expect(
    tail.captures.some((token) => text.slice(token.startIndex, token.endIndex) === 'finish'),
  ).toBe(true)
  expect((await client.inspectRetention())?.source.sourceUnits).toBe(text.length)
})

it.each([
  ['typescript', 'const answer: number = 42;\n'],
  ['typescript', 'const value = `first\nsecond`;\n/* one\ntwo */\nconst n = 1;\n'],
  ['tsx', 'const view = <Box value={1}><span>hello</span></Box>;\n'],
  ['tsx', 'const identity = <T,>(value: T): T => value;\n'],
  ['html', '<script>const answer = 42;</script>\n<style>body { color: red }</style>\n'],
])('replaces %s preview tokens with complete analysis', async (languageId, prefix) => {
  const doc = document(prefix + ' '.repeat(70_000), languageId)
  await doc.run()
  const range = { startIndex: 0, endIndex: prefix.length }
  const preview = await doc.runtime.queryRange(range)
  expect(preview.projection.analysis?.kind).toBe('partial')
  await expect.poll(() => doc.runtime.getResult().projection.analysis?.kind).toBe('full')
  const completed = await doc.runtime.queryRange(range)
  expect(completed.projection.analysis?.kind).toBe('full')
  expect(completed.projection.source).toEqual(preview.projection.source)
  await expectBaselineTokens(doc, prefix + ' '.repeat(70_000), languageId, range)
})

it.each([
  [
    'typescript',
    'class Large {\n',
    '  method(value: number): string { return `${value}` }\n',
    '}\n',
  ],
  ['typescript', 'export function large() {\n', '  const item = compute(1, "one");\n', '}\n'],
  ['typescript', 'const a = 1;\n', 'const value_1: number = compute(1, "one");\n', ''],
])(
  'previews %s while the cut leaves an error past the visible range',
  async (languageId, prefix, line, suffix) => {
    const text = prefix + line.repeat(Math.ceil(120_000 / line.length)) + suffix
    const doc = document(text, languageId)
    await doc.run()
    const range = { startIndex: 0, endIndex: 400 }
    const preview = await doc.runtime.queryRange(range)
    expect(preview.projection.analysis?.kind).toBe('partial')
    expect(preview.captures.length).toBeGreaterThan(0)
    await expect.poll(() => doc.runtime.getResult().projection.analysis?.kind).toBe('full')
    const complete = await doc.runtime.queryRange(range)
    const visible = (result: typeof preview) =>
      result.captures
        .filter((capture) => capture.startIndex < range.endIndex)
        .map((capture) => ({ ...capture, endIndex: Math.min(range.endIndex, capture.endIndex) }))
    expect(visible(preview)).toEqual(visible(complete))
  },
)

it('previews a parameter list that its arrow settles beyond the visible range', async () => {
  const visible = 'function outer() {\n  const fn = (value'
  const parameters = ',\n    parameter: number'.repeat(400)
  const text = visible + parameters + ') => value\n' + 'const a = 1;\n'.repeat(10_000) + '}\n'
  expect(parameters.length).toBeGreaterThan(4096)
  const doc = document(text)
  await doc.run()
  const range = { startIndex: 0, endIndex: visible.length }
  const preview = await doc.runtime.queryRange(range)
  expect(preview.projection.analysis?.kind).toBe('partial')
  await expect.poll(() => doc.runtime.getResult().projection.analysis?.kind).toBe('full')
  const complete = await doc.runtime.queryRange(range)
  const inRange = (result: typeof preview) =>
    result.captures.filter((capture) => capture.startIndex < range.endIndex)
  expect(inRange(preview)).toEqual(inRange(complete))
})

it('keeps the whole lookahead when a line ends right after the visible range', async () => {
  const visible = 'function outer() {\n  const fn = (value'
  const text =
    visible +
    ', other)\n' +
    ' '.repeat(10_000) +
    '=> value;\n' +
    'const a = 1;\n'.repeat(10_000) +
    '}\n'
  const doc = document(text)
  await doc.run()
  const range = { startIndex: 0, endIndex: visible.length }
  const preview = await doc.runtime.queryRange(range)
  expect(preview.projection.analysis?.kind).toBe('partial')
  expect(preview.projection.analysis?.coveredRange.endIndex).toBeGreaterThanOrEqual(
    visible.length + 16_384,
  )
  await expect.poll(() => doc.runtime.getResult().projection.analysis?.kind).toBe('full')
  const complete = await doc.runtime.queryRange(range)
  const inRange = (result: typeof preview) =>
    result.captures.filter((capture) => capture.startIndex < range.endIndex)
  expect(inRange(preview)).toEqual(inRange(complete))
})

it('previews a jump near the end of the prefix when the prefix parses cleanly', async () => {
  const line = 'const answer: number = 42;\n'
  const doc = document(line.repeat(50_000))
  await doc.run()
  // Less than the full lookahead fits between this range and the end of the prefix.
  const range = { startIndex: line.length * 2100, endIndex: line.length * 2110 }
  expect(range.endIndex + 16_384).toBeGreaterThan(65_536)
  const preview = await doc.runtime.queryRange(range)
  expect(preview.projection.analysis?.kind).toBe('partial')
  expect(preview.captures.length).toBeGreaterThan(0)
  await expect.poll(() => doc.runtime.getResult().projection.analysis?.kind).toBe('full')
  const complete = await doc.runtime.queryRange(range)
  expect(preview.captures).toEqual(complete.captures)
})

it('waits for the complete tree near the end of the prefix when the prefix has an error', async () => {
  const line = 'const answer: number = 42;\n'
  const doc = document('const = ;\n' + line.repeat(50_000))
  await doc.run()
  // An error above the range waits too, even with the full lookahead parsed: it can be the opener
  // of a comment or string whose recovery reads the range as code.
  const early = { startIndex: line.length * 100, endIndex: line.length * 110 }
  expect((await doc.runtime.queryRange(early)).projection.analysis?.kind).toBe('full')
  // Near the end of the prefix the lookahead is cut short, and any error waits.
  const late = { startIndex: line.length * 2100, endIndex: line.length * 2110 }
  expect((await doc.runtime.queryRange(late)).projection.analysis?.kind).toBe('full')
})

it('previews a jump near the end of the prefix when only the prefix limit cuts a comment', async () => {
  const line = 'const answer: number = 42;\n'
  // The comment starts after the short lookahead of the range and runs past the prefix limit.
  const text = line.repeat(2100).padEnd(60_000) + '/*' + 'comment\n'.repeat(3000) + '*/\n'
  const doc = document(text)
  await doc.run()
  const result = await doc.runtime.queryRange({ startIndex: 54_700, endIndex: 55_000 })
  expect(result.projection.analysis?.kind).toBe('partial')
  expect(result.captures.length).toBeGreaterThan(0)
})

it('converges when text past the lookahead changes a visible token', async () => {
  const visible = 'function outer() {\n  const fn = (value'
  const text = visible + ', other)' + ' '.repeat(70_000) + '=> value;\n}'
  const doc = document(text)
  await doc.run()
  await doc.runtime.queryRange({ startIndex: 0, endIndex: visible.length })
  await expectBaselineTokens(doc, text, 'typescript', { startIndex: 0, endIndex: visible.length })
})

it('never treats a preview tree as complete context after a jump', async () => {
  const doc = document('/*' + 'comment\n'.repeat(12_000) + '*/\nconst answer = 42;\n')
  await doc.run()
  const first = await doc.runtime.queryRange({ startIndex: 0, endIndex: 100 })
  expect(first.folds).toEqual([])
  const range = { startIndex: 80_000, endIndex: 80_100 }
  const jumped = await doc.runtime.queryRange(range)
  expect(jumped.projection.analysis?.kind).toBe('full')
  expect(jumped.captures.every((capture) => capture.captureName === 'comment')).toBe(true)
})

it('waits for complete context when truncation changes a crossing comment grammar', async () => {
  const doc = document('/*' + 'comment\n'.repeat(10_000) + '*/\nconst answer = 42;\n')
  await doc.run()
  const result = await doc.runtime.queryRange({ startIndex: 0, endIndex: 100 })
  expect(result.projection.analysis?.kind).toBe('full')
  expect(result.captures.length).toBeGreaterThan(0)
  expect(result.captures.every((capture) => capture.captureName === 'comment')).toBe(true)
})

it.each([
  ['typescript', 'const label = `', 'line\n'.repeat(16_000), '`;\n'],
  ['tsx', 'const view = <Box>', 'text '.repeat(16_000), '</Box>;\n'],
  ['tsx', 'const identity = <T>(value: T): T => value;\n', ' '.repeat(80_000), ''],
])(
  'keeps visible %s tokens correct across ambiguous preview boundaries',
  async (languageId, prefix, body, suffix) => {
    const doc = document(prefix + body + suffix, languageId)
    await doc.run()
    const range = { startIndex: 0, endIndex: 100 }
    const initial = await doc.runtime.queryRange(range)
    await expect.poll(() => doc.runtime.getResult().projection.analysis?.kind).toBe('full')
    const complete = await doc.runtime.queryRange(range)
    const visible = (result: typeof initial) =>
      result.captures.map((capture) => ({
        ...capture,
        startIndex: Math.max(range.startIndex, capture.startIndex),
        endIndex: Math.min(range.endIndex, capture.endIndex),
      }))
    expect(visible(initial)).toEqual(visible(complete))
  },
)

it('cancels superseded background publication when the canonical source changes', async () => {
  const doc = document('const answer: number = 42;\n'.repeat(400_000))
  await doc.run()
  const published: number[] = []
  const unsubscribe = doc.runtime.subscribeResults((read) =>
    published.push(read.revision.point.textVersion),
  )
  await doc.runtime.queryRange({ startIndex: 0, endIndex: 100 })
  const edited = await doc.edit([{ from: 0, to: 5, text: 'let' }])
  expect(edited.projection.source?.point.textVersion).toBe(
    doc.buffer.getDocumentSyncPoint().textVersion,
  )
  await doc.runtime.queryRange({ startIndex: 0, endIndex: 100 })
  await expect.poll(() => doc.runtime.getResult().projection.analysis?.kind).toBe('full')
  expect(published.length).toBeGreaterThan(0)
  expect(
    published.every((version) => version === edited.projection.source?.point.textVersion),
  ).toBe(true)
  unsubscribe()
})

it('releases a disposed bootstrap and never publishes its background result', async () => {
  const client = createWorkerClient()
  const doc = document(
    'const answer: number = 42;\n'.repeat(400_000),
    'typescript',
    'range',
    client,
  )
  await doc.run()
  let publications = 0
  doc.runtime.subscribeResults(() => publications++)
  await doc.runtime.queryRange({ startIndex: 0, endIndex: 100 })
  doc.dispose()
  await client.awaitIdleFence()
  const retention = await client.inspectRetention()
  expect(publications).toBe(0)
  expect(retention).toMatchObject({ documentCount: 0, snapshotCount: 0, treeCount: 0 })
})

it('starts the active language during setText, leaving plain and unknown text idle', async () => {
  const host = globalThis.document.createElement('div')
  host.style.cssText = 'width:640px;height:240px'
  globalThis.document.body.append(host)
  const owner = createTreeSitterWorkerOwner()
  const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
  const editor = new Editor(host, {
    languageId: 'typescript',
    plugins: [createTreeSitterLanguagePlugin(TREE_SITTER_LANGUAGE_CONTRIBUTIONS, { provider })],
  })
  try {
    editor.setText('plain', { languageId: null })
    editor.setText('unknown', { languageId: 'not-installed' })
    expect(owner.inspect().lifecycle).toBe('idle')
    editor.setText('const value: number = 1')
    expect(owner.inspect().lifecycle).toBe('initializing')
    await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
    expect(owner.inspect().workerGeneration).toBe(1)
  } finally {
    editor.dispose()
    host.remove()
    await provider.dispose()
    await owner.dispose()
  }
})

it('replaces provisional syntax in a mounted editor without another edit or scroll', async () => {
  const host = globalThis.document.createElement('div')
  host.style.cssText = 'width:800px;height:400px'
  globalThis.document.body.append(host)
  const editor = new Editor(host, {
    plugins: [
      createFoldingPlugin(),
      createTreeSitterLanguagePlugin(TREE_SITTER_LANGUAGE_CONTRIBUTIONS),
    ],
  })
  try {
    editor.setText('function answer() {\n  return 42;\n}\n' + ' '.repeat(70_000), {
      languageId: 'typescript',
    })
    await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
    await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
    await expect
      .poll(() => editor['syntax']['revision']?.session?.getResult().projection.analysis?.kind)
      .toBe('full')
    await expect.poll(() => editor['folds']!.syntaxFoldProjection().length).toBeGreaterThan(0)
    expect(editor['syntax'].tokens.length).toBeGreaterThan(0)
  } finally {
    editor.dispose()
    host.remove()
  }
})

it('keeps painting frames while scrolling a large file after its preview is replaced', async () => {
  const host = globalThis.document.createElement('div')
  host.style.cssText = 'width:1200px;height:800px;display:flex;flex-direction:column'
  globalThis.document.body.append(host)
  const editor = new Editor(host, {
    plugins: [createTreeSitterLanguagePlugin(TREE_SITTER_LANGUAGE_CONTRIBUTIONS)],
  })
  try {
    await expect
      .poll(() => typeof editor['syntax']['requests']?.loadSyntaxRangeResult)
      .toBe('function')
    // The freeze this guards against was a range request loop: the view kept asking for the same few
    // ranges and starved the page, timers included. Past the cap the requests stop being answered,
    // which ends such a loop so the assertions below can report it instead of hanging the run.
    const syntax = editor['syntax']
    const requests = syntax['requests']
    const loadRange = requests.loadSyntaxRangeResult.bind(requests)
    const rangeRequestCap = 2_000
    const answers: {
      readonly kind: string
      readonly source: string
      readonly range: EditorSyntaxRange
      /** The number of counted requests when this one started. */
      readonly request: number
    }[] = []
    let rangeRequests = 0
    // While held, look-ahead answers do not arrive either, so only the answers to shown text do.
    let lookAheadHeld = false
    // While set, every range the view asks for is listed.
    let neighbours: string[] | null = null
    requests.loadSyntaxRangeResult = async (...args: Parameters<typeof loadRange>) => {
      const [range, source] = args as unknown as [EditorSyntaxRange, string]
      // Background warming is held: it can answer so much around the viewport that the scroll never
      // needs the range answers that looped.
      if (source === 'warm') return new Promise<never>(() => undefined)
      if (lookAheadHeld && source === 'prefetch') return new Promise<never>(() => undefined)
      if (neighbours && source === 'visible')
        neighbours.push(`${range.startIndex}-${range.endIndex}`)
      rangeRequests++
      const request = rangeRequests
      if (rangeRequests > rangeRequestCap) return new Promise<never>(() => undefined)
      const loaded: { readonly result: EditorSyntaxResult } = await loadRange(...args)
      const kind = loaded.result.projection.analysis?.kind ?? 'none'
      answers.push({ kind, source, range, request })
      return loaded
    }
    editor.setText(generatedModule(50_000), { languageId: 'typescript' })
    // The loop began after the complete analysis replaced the painted preview, and after typing:
    // both leave a token store the range answers no longer own, and the frame trim then kept only
    // two of the range answers on screen, so three neighbours displaced each other without end.
    let published = false
    const unsubscribe = syntax['revision'].retained.onDidProduceSyntax(() => {
      published = true
    })
    // Waits here only catch a stuck page. The middle's answer needs the complete parse, which
    // takes seconds on a slow machine.
    await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
    expect(answers[0]?.kind).toBe('partial')
    const middle = Math.floor(editor.getState().length / 2)
    editor.setSelection(middle, middle, { reveal: true })
    editor.focus()
    // Once the middle has been answered and the complete analysis has published, type and then
    // scroll, as the freeze's reproduction did. The steps are spaced like a person scrolling. The
    // frame cap only catches a stuck page; it judges no speed.
    await expect
      .poll(() =>
        answers.some(
          (answer) =>
            answer.source === 'visible' &&
            answer.range.startIndex <= middle &&
            middle < answer.range.endIndex,
        ),
      )
      .toBe(true)
    await expect.poll(() => published).toBe(true)
    unsubscribe()
    // Held from before the typing: a look-ahead answer landing after it would cover the strips
    // the steps below expose, and nothing would be asked for.
    lookAheadHeld = true
    await userEvent.keyboard('const value = 42; ')
    await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
    const requestsBeforeScroll = rangeRequests
    const scroll: HTMLElement = editor['view'].scrollElement
    // First the loop's conditions on purpose. With look-ahead answers held, each step waits for
    // the answer to the strip of text it brought into range, so the answers to the typed-in
    // frame and to every strip lie side by side in range at once. The steps are short: a strip
    // of a few lines seldom holds a fold of its own, and those were the answers that got
    // dropped. Each range is asked for once.
    const asked: string[] = []
    neighbours = asked
    for (let step = 0; step < 24; step++) {
      scroll.scrollTop += 100
      expect(await frameOrTimeout(10_000)).toBe('frame')
      // Ready again once the strip is answered. A loop hits the request cap instead, long
      // before the wait runs out.
      await expect
        .poll(() => rangeRequests >= rangeRequestCap || editor.getState().syntaxStatus === 'ready')
        .toBe(true)
      expect(rangeRequests).toBeLessThan(rangeRequestCap)
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await frameOrTimeout(10_000)).toBe('frame')
    neighbours = null
    lookAheadHeld = false
    expect(asked.length).toBeGreaterThanOrEqual(3)
    expect(asked).toEqual(Array.from(new Set(asked)))
    expect(rangeRequests).toBeLessThan(rangeRequestCap)
    // Then uneven steps, with look-ahead answers arriving, line the scroll up against range
    // answers in many other ways.
    for (let step = 0; step < 120; step++) {
      scroll.scrollTop += [600, 400, 200][step % 3]!
      expect(await frameOrTimeout(10_000)).toBe('frame')
      expect(rangeRequests).toBeLessThan(rangeRequestCap)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await frameOrTimeout(10_000)).toBe('frame')
    expect(rangeRequests).toBeLessThan(rangeRequestCap)
    // The scroll reached text far below the middle, a complete answer to a request made after the
    // scroll began covers it, and syntax colors are registered on the rows shown there.
    const reached: EditorSyntaxRange = syntax['options'].getVisibleSyntaxRange()
    expect(reached.startIndex).toBeGreaterThan(middle + 20_000)
    const covers = (range: EditorSyntaxRange) =>
      range.startIndex <= reached.startIndex && reached.endIndex <= range.endIndex
    await expect
      .poll(() =>
        answers.some(
          (answer) =>
            answer.request > requestsBeforeScroll && answer.kind === 'full' && covers(answer.range),
        ),
      )
      .toBe(true)
    await expect.poll(() => visibleSyntaxHighlights(host, scroll)).toBeGreaterThan(0)
  } finally {
    editor.dispose()
    host.remove()
  }
}, 120_000)

it('paints a scroll during the preview like the complete analysis, with bounded worker asks', async () => {
  // Every range the worker is asked for, including asks repeated after the complete analysis.
  const asked: EditorSyntaxRange[] = []
  const queryRange = TreeSitterWorkerClient.prototype.queryRange
  TreeSitterWorkerClient.prototype.queryRange = function (
    this: TreeSitterWorkerClient,
    ...args: Parameters<typeof queryRange>
  ) {
    asked.push(args[0].range)
    return queryRange.apply(this, args)
  }
  const scrolled = scrollingEditor()
  let settled: ReturnType<typeof scrollingEditor> | null = null
  try {
    const { editor, scroll } = scrolled
    const text = generatedModule(50_000)
    editor.setText(text, { languageId: 'typescript' })
    await expect.poll(() => editor.getState().initialHighlightStatus).toBe('painted')
    const askedBeforeScroll = asked.length
    // Scroll at frame pace from the first paint, while the complete analysis is still running.
    // The frame cap only catches a stuck page; it judges no speed.
    let stepsDuringPreview = 0
    for (let step = 0; step < 60; step++) {
      if (analysisKind(editor) === 'partial') stepsDuringPreview++
      scroll.scrollTop += 600
      expect(await frameOrTimeout(10_000)).toBe('frame')
    }
    expect(stepsDuringPreview).toBeGreaterThan(0)
    await expect.poll(() => analysisKind(editor)).toBe('full')
    await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
    await expect.poll(() => paintedRows(scrolled.host, scroll).length).toBeGreaterThan(0)
    await workerIdle(asked)

    // A guard against the look-ahead growing back: with its window at 250,000 characters ahead and
    // asked for on every step, this kind of scroll asked for over ten million characters.
    const scrollAsks = asked.slice(askedBeforeScroll)
    const chars = scrollAsks.reduce((total, range) => total + range.endIndex - range.startIndex, 0)
    expect(chars).toBeLessThan(6_000_000)

    // The settled viewport is painted exactly as a view that waited for the complete analysis.
    const scrollTop = scroll.scrollTop
    const painted = paintedRows(scrolled.host, scroll)
    expect(painted.length).toBeGreaterThan(0)
    const brackets = shownBrackets(editor)
    expect(brackets.length).toBeGreaterThan(0)
    scrolled.dispose()
    const reference = scrollingEditor()
    settled = reference
    reference.editor.setText(text, { languageId: 'typescript' })
    await expect.poll(() => analysisKind(reference.editor)).toBe('full')
    reference.scroll.scrollTop = scrollTop
    expect(await frameOrTimeout(10_000)).toBe('frame')
    await expect.poll(() => reference.editor.getState().syntaxStatus).toBe('ready')
    await expect.poll(() => paintedRows(reference.host, reference.scroll)).toEqual(painted)
    expect(shownBrackets(reference.editor)).toEqual(brackets)
  } finally {
    TreeSitterWorkerClient.prototype.queryRange = queryRange
    scrolled.dispose()
    settled?.dispose()
  }
}, 120_000)

function scrollingEditor() {
  const host = globalThis.document.createElement('div')
  host.style.cssText = 'width:1200px;height:800px;display:flex;flex-direction:column'
  globalThis.document.body.append(host)
  const editor = new Editor(host, {
    plugins: [createTreeSitterLanguagePlugin(TREE_SITTER_LANGUAGE_CONTRIBUTIONS)],
  })
  let disposed = false
  return {
    host,
    editor,
    scroll: editor['view'].scrollElement as HTMLElement,
    dispose: () => {
      if (disposed) return
      disposed = true
      editor.dispose()
      host.remove()
    },
  }
}

function analysisKind(editor: Editor): string | undefined {
  return editor['syntax']['revision']?.session?.getResult().projection.analysis?.kind
}

/** Waits until no range has been asked for over a quiet half second. */
async function workerIdle(asked: readonly EditorSyntaxRange[]): Promise<void> {
  let count = -1
  while (count !== asked.length) {
    count = asked.length
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

/**
 * Each painted syntax token on a shown row: its row offset, column, text and the CSS declarations
 * its highlight paints with. Editors name their highlights independently, so the declarations,
 * not the names, are compared.
 */
function paintedRows(host: HTMLElement, scroll: HTMLElement): string[] {
  const viewport = scroll.getBoundingClientRect()
  const painted: string[] = []
  for (const [name, highlight] of CSS.highlights) {
    if (!name.startsWith('editor-shared-token-')) continue
    for (const range of highlight) {
      const node = (range as AbstractRange).startContainer
      if (!host.contains(node)) continue
      const element = node instanceof Element ? node : node.parentElement
      if (!element) continue
      const box = element.getBoundingClientRect()
      if (box.height === 0 || box.bottom <= viewport.top || box.top >= viewport.bottom) continue
      const { startOffset, endOffset, endContainer } = range as AbstractRange
      const end = endContainer === node ? endOffset : undefined
      const text = (node.textContent ?? '').slice(startOffset, end)
      const top = Math.round(box.top - viewport.top)
      painted.push(`${top}|${startOffset}|${text}|${highlightDeclarations(name)}`)
    }
  }
  return painted.toSorted()
}

/**
 * The brackets on the shown rows, by position. Depths count from the start of the answer that
 * supplied them, so two views that asked for different ranges can number them differently.
 */
function shownBrackets(editor: Editor): string[] {
  const rows = editor['view'].getState().mountedRows
  const start: number = rows[0]?.startOffset ?? 0
  const end: number = rows.at(-1)?.endOffset ?? 0
  return editor['syntax'].brackets
    .filter((bracket: { index: number }) => bracket.index >= start && bracket.index < end)
    .map((bracket: { index: number; char: string }) => `${bracket.index}${bracket.char}`)
}

/** The declarations of every `::highlight(name)` rule on the page. */
function highlightDeclarations(name: string): string {
  const sheets = Array.from(globalThis.document.styleSheets).concat(
    globalThis.document.adoptedStyleSheets,
  )
  const declarations: string[] = []
  for (const sheet of sheets) {
    for (const rule of Array.from(sheet.cssRules)) {
      if (rule instanceof CSSStyleRule && rule.selectorText.includes(`::highlight(${name})`))
        declarations.push(rule.style.cssText)
    }
  }
  return declarations.length ? declarations.toSorted().join(' ') : `no rule for ${name}`
}

function generatedModule(lines: number): string {
  const out: string[] = []
  for (let line = 0; line < lines; line++) out.push(generatedLine(line))
  return out.join('\n')
}

function generatedLine(line: number): string {
  if (line % 25 === 0) return `// section ${line}`
  if (line % 25 === 1)
    return `export function helper_${line}(value: number, label: string): string {`
  if (line % 25 === 2) return `  return label + ":" + String(value * ${line})`
  if (line % 25 === 3) return '}'
  return `export const item_${line}: number = computeValue(${line}, "label-${line}");`
}

function visibleSyntaxHighlights(host: HTMLElement, scroll: HTMLElement): number {
  const viewport = scroll.getBoundingClientRect()
  let count = 0
  for (const [name, highlight] of CSS.highlights) {
    if (!name.startsWith('editor-shared-token-')) continue
    for (const range of highlight) {
      const node = (range as AbstractRange).startContainer
      if (!host.contains(node)) continue
      const element = node instanceof Element ? node : node.parentElement
      if (!element) continue
      const box = element.getBoundingClientRect()
      if (box.height > 0 && box.bottom > viewport.top && box.top < viewport.bottom) count++
    }
  }
  return count
}

function frameOrTimeout(timeoutMs: number): Promise<'frame' | 'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), timeoutMs)
    requestAnimationFrame(() => {
      clearTimeout(timer)
      resolve('frame')
    })
  })
}

it.each([
  ['terminated call', 'foo();\n', ' '.repeat(80_000)],
  ['distant call continuation', 'foo', ' '.repeat(80_000) + '(42);\n'],
  ['distant arrow continuation', 'const foo = ', ' '.repeat(80_000) + '() => 42;\n'],
])('converges to baseline token styles for a %s', async (_name, prefix, suffix) => {
  const text = prefix + suffix
  const doc = document(text)
  await doc.run()
  await doc.runtime.queryRange({ startIndex: 0, endIndex: prefix.length })
  await expectBaselineTokens(doc, text, 'typescript', { startIndex: 0, endIndex: prefix.length })
})

it('paints function declarations provisionally without a statement-kind whitelist', async () => {
  const prefix = 'function answer() { return 42; }\n'
  const text = prefix + ' '.repeat(80_000)
  const doc = document(text)
  await doc.run()
  const range = { startIndex: 0, endIndex: prefix.length }
  const initial = await doc.runtime.queryRange(range)
  expect(initial.projection.analysis?.kind).toBe('partial')
  expect(initial.projection.analysis?.coveredRange.endIndex).toBe(prefix.length + 16_384)
  expect(initial.folds).toEqual([])
  expect(initial.errors).toEqual([])
  expect(initial.brackets).toEqual([])
  expect(initial.injections).toEqual([])
  await expectBaselineTokens(doc, text, 'typescript', range)
})

it.each([
  ['typescript`foo`;\n', 'typescript`(42);`;', 'function'],
  ['sql`SELECT foo`;\n', 'sql`(42);`;', 'function'],
  ['sql`SELECT foo`;\n', 'sql`.bar;`;', 'type'],
])('converges combined injection colors for %s', async (prefix, suffix, finalStyle) => {
  const text = prefix + ' '.repeat(80_000) + suffix
  const doc = document(text)
  await doc.run()
  const range = { startIndex: 0, endIndex: prefix.length }
  const initial = await doc.runtime.queryRange(range)
  expect(initial.projection.analysis?.kind).toBe('partial')
  expect(initial.injections).toEqual([])
  await expectBaselineTokens(doc, text, 'typescript', range)
  const complete = await doc.runtime.queryRange(range)
  const identifier = prefix.indexOf('foo')
  const resolved = toEditorTokenStore(complete.tokens)
    .toTokens()
    .find((token) => token.start <= identifier && identifier < token.end)
  expect(resolved?.style.color).toBe(`var(--editor-syntax-${finalStyle})`)
})

async function expectBaselineTokens(
  doc: ReturnType<typeof document>,
  text: string,
  languageId: string,
  range: { readonly startIndex: number; readonly endIndex: number },
) {
  await expect.poll(() => doc.runtime.getResult().projection.analysis?.kind).toBe('full')
  const complete = await doc.runtime.queryRange(range)
  const baseline = document(text, languageId, 'full')
  await baseline.run()
  const reference = await baseline.runtime.queryRange(range)
  expect(reference.projection.analysis?.kind).toBe('full')
  expect(toEditorTokenStore(complete.tokens).toTokens()).toEqual(
    toEditorTokenStore(reference.tokens).toTokens(),
  )
  expect(complete.captures).toEqual(reference.captures)
}
