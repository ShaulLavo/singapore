import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import { createEditorDocumentAnalysis } from '@singapore-editor/core/internals'
import {
  createEditorBufferSession,
  createEditorTextBuffer,
  importVscodeTheme,
  toEditorTokenStore,
  type EditorSyntaxRange,
  type EditorToken,
  type VscodeTheme,
} from '@singapore-editor/core'
import githubDark from '@shikijs/themes/github-dark'
import githubLight from '@shikijs/themes/github-light'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '../../tree-sitter-languages/src/catalog.generated'
import {
  computeVscodeThemeRevision,
  createTreeSitterLanguagePlugin,
  createTreeSitterSyntaxProvider,
  createTreeSitterWorkerOwner,
  resolveTreeSitterLanguageContribution,
  type TreeSitterSyntaxProvider,
  type TreeSitterThemeOptions,
  type TreeSitterThemeSelection,
  type TreeSitterWorkerOwner,
} from '../src/index'
import type { ParsedDocument, ParsedLayer } from '../src/treeSitter/parsedDocument'
import { ensureLayerRangeIndex } from '../src/treeSitter/scopeCompatSweep'
import { __treeSitterWorkerInternalsForTests } from '../src/treeSitter/treeSitterWorkerMain'
import { ensureRuntime } from '../src/treeSitter/workerLanguageRuntime'
import type { TreeSitterWorkerRequest } from '../src/treeSitter/types'
import { TreeSitterLanguageRegistry } from '../src/treeSitter/registry'
import { TreeSitterWorkerClient } from '../src/treeSitter/workerClient'
import { createTreeSitterThemeController } from '../src/treeSitter/themeController'
import { createTreeDocument, disposeTreeDocuments } from './factories/document'

const owners: TreeSitterWorkerOwner[] = []
const cleanups: (() => void)[] = []

afterEach(async () => {
  disposeTreeDocuments()
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
  await Promise.all(owners.splice(0).map((owner) => owner.dispose()))
})

type Deferred<T> = {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeTheme(
  name: string,
  keywordColor: string,
  background = '#101216',
  foreground = '#e2e6ec',
): VscodeTheme {
  return {
    name,
    type: 'dark',
    colors: { 'editor.background': background, 'editor.foreground': foreground },
    tokenColors: [
      { scope: ['keyword', 'storage'], settings: { foreground: keywordColor } },
      { scope: ['string'], settings: { foreground: '#66cc88' } },
      { scope: ['comment'], settings: { foreground: '#7f8c98', fontStyle: 'italic' } },
      { scope: ['constant.numeric'], settings: { foreground: '#f0b860' } },
    ],
  }
}

function makeProvider(
  owner: TreeSitterWorkerOwner,
  theme?: TreeSitterThemeOptions,
  ids?: readonly string[],
): TreeSitterSyntaxProvider {
  const provider = createTreeSitterSyntaxProvider({ workerOwner: owner, theme })
  const list = ids
    ? TREE_SITTER_LANGUAGE_CONTRIBUTIONS.filter((entry) => ids.includes(entry.id))
    : TREE_SITTER_LANGUAGE_CONTRIBUTIONS
  for (const contribution of list) {
    provider.registerLanguage(contribution, { replace: true })
  }
  cleanups.push(() => {
    void provider.dispose()
  })
  return provider
}

function mountHost(width = 720, height = 320): HTMLElement {
  const host = document.createElement('div')
  host.style.cssText = `width:${width}px;height:${height}px;position:relative;`
  document.body.append(host)
  cleanups.push(() => host.remove())
  return host
}

function displayedHighlightColors(host: HTMLElement): { ranges: number; colors: string[] } {
  const ruleColors = new Map<string, string>()
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (const rule of rules) {
      if (!(rule instanceof CSSStyleRule)) continue
      const match = /::highlight\(([^)]+)\)/.exec(rule.selectorText)
      if (match?.[1] && rule.style.color) ruleColors.set(match[1], rule.style.color)
    }
  }
  let ranges = 0
  const colors = new Set<string>()
  for (const [name, highlight] of CSS.highlights) {
    if (!name.startsWith('editor-shared-token-')) continue
    let inHost = false
    for (const range of highlight) {
      if (host.contains(range.startContainer)) {
        ranges += 1
        inHost = true
      }
    }
    if (inHost) {
      const color = ruleColors.get(name)
      if (color) colors.add(color)
    }
  }
  return { ranges, colors: Array.from(colors) }
}

function sliceTokensToWindow(
  tokens: readonly EditorToken[],
  range: EditorSyntaxRange,
): EditorToken[] {
  const out: EditorToken[] = []
  for (const token of tokens) {
    const start = Math.max(token.start, range.startIndex)
    const end = Math.min(token.end, range.endIndex)
    if (end <= start) continue
    const prev = out.at(-1)
    if (
      prev &&
      prev.end === start &&
      prev.style.color === token.style.color &&
      prev.style.backgroundColor === token.style.backgroundColor &&
      prev.style.fontStyle === token.style.fontStyle &&
      prev.style.fontWeight === token.style.fontWeight &&
      prev.style.textDecoration === token.style.textDecoration
    ) {
      out[out.length - 1] = { start: prev.start, end, style: prev.style }
      continue
    }
    out.push({ start, end, style: token.style })
  }
  return out
}

function make100kTs(): string {
  return Array.from(
    { length: 100_000 },
    (_, i) => `export const row_${String(i).padStart(5, '0')} = "value_${i}"; // line ${i}\n`,
  ).join('')
}

describe('Viewport-first unified Tree-sitter VS Code theming', () => {
  it('paints 100k-line TypeScript viewport-first before background parse finishes, handles large jumps, and retains 1 document', async () => {
    const holdBackgroundParse = createDeferred<void>()
    let backgroundParseHeld = false
    let backgroundParseReleased = false
    let heldMessage: { worker: Worker; post: (msg: unknown) => void; msg: unknown } | null = null

    const owner = createTreeSitterWorkerOwner({
      workerFactory: () => {
        const worker = new Worker(
          new URL('../src/treeSitter/treeSitter.worker.ts', import.meta.url),
          { type: 'module' },
        )
        const originalPost = worker.postMessage.bind(worker)
        vi.spyOn(worker, 'postMessage').mockImplementation((message: TreeSitterWorkerRequest) => {
          if (
            message.payload.type === 'parse' &&
            message.payload.resultMode === 'parseOnly' &&
            !backgroundParseHeld
          ) {
            backgroundParseHeld = true
            heldMessage = { worker, post: originalPost, msg: message }
            void holdBackgroundParse.promise.then(() => {
              backgroundParseReleased = true
              originalPost(message)
            })
            return
          }
          originalPost(message)
        })
        return worker
      },
    })
    owners.push(owner)

    const tsLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!
    const darkPalette = importVscodeTheme(githubDark)
    const provider = createTreeSitterSyntaxProvider({
      workerOwner: owner,
      theme: {
        current: () => ({ format: 'vscode', theme: 'github-dark' }),
        resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
      },
    })
    cleanups.push(() => {
      void provider.dispose()
    })

    const host = mountHost()
    const editor = new Editor(host, {
      plugins: [createTreeSitterLanguagePlugin([tsLang], { provider })],
    })
    cleanups.push(() => editor.dispose())

    const source100k = make100kTs()
    editor.setText(source100k, { languageId: 'typescript' })

    // Initial paint MUST complete while the background full parseOnly is still held (never released).
    await vi.waitFor(
      () => {
        expect(editor.getState().initialHighlightStatus).toBe('painted')
        const painted = displayedHighlightColors(host)
        expect(painted.ranges).toBeGreaterThan(0)
        expect(painted.colors.length).toBeGreaterThan(1)
        expect(painted.colors.every((color) => !color.includes('var('))).toBe(true)
        const view = host.querySelector<HTMLElement>('[data-editor-theme-type="dark"]')
        expect(view?.style.getPropertyValue('--editor-background')).toBe(
          darkPalette.backgroundColor,
        )
        expect(view?.style.getPropertyValue('--editor-foreground')).toBe(
          darkPalette.foregroundColor,
        )
      },
      { timeout: 15_000 },
    )
    expect(backgroundParseReleased).toBe(false)

    // completeAnalysis() yields a macrotask before posting parseOnly, so wait for the hold
    // before releasing it and asserting unified full-document retention.
    await vi.waitFor(
      () => {
        expect(backgroundParseHeld).toBe(true)
        expect(heldMessage).not.toBeNull()
      },
      { timeout: 15_000 },
    )

    // Release background full parse and verify unified retention (1 document, 1 snapshot, 1 tree).
    holdBackgroundParse.resolve()
    await owner.awaitIdleFence()
    const retention = await owner.inspectRetention()
    expect(retention).toMatchObject({
      documentCount: 1,
      snapshotCount: 1,
      treeCount: 1,
    })

    // Jump to line 50,000 and line 99,990 and verify visible highlights paint with bounded tokens.
    for (const targetLine of [50_000, 99_990]) {
      const needle = `row_${String(targetLine).padStart(5, '0')}`
      const offset = source100k.indexOf(needle)
      expect(offset).toBeGreaterThan(0)
      editor.setSelection(offset, offset)
      await vi.waitFor(
        () => {
          expect(host.textContent).toContain(needle)
          const painted = displayedHighlightColors(host)
          expect(painted.ranges).toBeGreaterThan(0)
          expect(painted.colors.length).toBeGreaterThan(1)
        },
        { timeout: 15_000 },
      )
    }

    editor.dispose()
    await owner.awaitIdleFence()
    const afterDispose = await owner.inspectRetention()
    expect(afterDispose).toMatchObject({
      documentCount: 0,
      snapshotCount: 0,
      treeCount: 0,
      source: { documentCount: 0, readCount: 0, pinCount: 0, sourceUnits: 0 },
    })
  }, 45_000)

  it('paints a 12,000-line crossing JSDoc comment past the bootstrap prefix identically to full-document highlighting', async () => {
    const backend = new TreeSitterWorkerClient()
    cleanups.push(() => {
      void backend.dispose()
    })
    const registry = new TreeSitterLanguageRegistry()
    const tsLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!
    registry.registerLanguage(tsLang)
    const theme = makeTheme('jsdoc-dark', '#ff4444')
    const themeController = createTreeSitterThemeController({
      current: () => ({ format: 'vscode', theme: 'jsdoc-dark' }),
      resolveTheme: async () => theme,
    })
    cleanups.push(() => themeController.dispose())

    const text = '/**\n' + 'comment\n'.repeat(12_000) + '*/\nconst answer = 42;\n'
    const windowRange: EditorSyntaxRange = { startIndex: 80_000, endIndex: 80_100 }

    // Full-mode reference
    const fullDoc = createTreeDocument({
      documentId: 'jsdoc-full.ts',
      languageId: 'typescript',
      languageResolver: registry,
      backend,
      syntaxMode: 'full',
      includeHighlights: true,
      themeController,
      text,
    })
    await fullDoc.run()
    const fullResult = await fullDoc.runtime.recolorFull()
    const expectedWindow = sliceTokensToWindow(
      toEditorTokenStore(fullResult.tokens).toTokens(),
      windowRange,
    )

    // Range-mode query strictly inside the 96,006-unit comment (past 65,536 bootstrap prefix)
    const rangeDoc = createTreeDocument({
      documentId: 'jsdoc-range.ts',
      languageId: 'typescript',
      languageResolver: registry,
      backend,
      syntaxMode: 'range',
      includeHighlights: true,
      themeController,
      text,
    })
    await rangeDoc.run()
    const rangeResult = await rangeDoc.runtime.queryRange(windowRange)
    expect(rangeResult.projection.analysis?.kind).toBe('full')
    const actualWindow = sliceTokensToWindow(
      toEditorTokenStore(rangeResult.tokens).toTokens(),
      windowRange,
    )

    expect(actualWindow.length).toBeGreaterThan(0)
    expect(actualWindow[0]?.style.color?.toLowerCase()).toBe('#7f8c98')
    expect(actualWindow).toEqual(expectedWindow)
  }, 30_000)

  it('switches themes on a warm editor with 0 parse/edit RPCs, clears chrome to editor palette, and recovers from resolver failure', async () => {
    const rpcTypes: string[] = []
    const owner = createTreeSitterWorkerOwner({
      workerFactory: () => {
        const worker = new Worker(
          new URL('../src/treeSitter/treeSitter.worker.ts', import.meta.url),
          { type: 'module' },
        )
        const originalPost = worker.postMessage.bind(worker)
        vi.spyOn(worker, 'postMessage').mockImplementation((message: TreeSitterWorkerRequest) => {
          rpcTypes.push(message.payload.type)
          originalPost(message)
        })
        return worker
      },
    })
    owners.push(owner)

    let selection: TreeSitterThemeSelection = { format: 'vscode', theme: 'red' }
    let failTheme = false
    const listeners = new Set<() => void>()
    const themes: Record<string, VscodeTheme> = {
      red: makeTheme('red', '#ff1122', '#111111', '#eeeeee'),
      blue: makeTheme('blue', '#2266ff', '#0a1428', '#d8e4ff'),
      light: { ...githubLight, name: 'light' },
    }
    const notify = () => {
      for (const listener of listeners) listener()
    }

    const provider = makeProvider(
      owner,
      {
        current: () => selection,
        resolveTheme: async (id) => {
          if (failTheme) throw new Error(`Theme ${id} unavailable`)
          return themes[id]!
        },
        onThemeChanged: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      ['typescript'],
    )

    const host = mountHost()
    const tsLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!
    const editor = new Editor(host, {
      plugins: [createTreeSitterLanguagePlugin([tsLang], { provider })],
    })
    cleanups.push(() => editor.dispose())

    editor.setText('export const greeting = "hello"\nconst value = 42\n', {
      languageId: 'typescript',
    })
    await vi.waitFor(
      () => {
        expect(editor.getState().initialHighlightStatus).toBe('painted')
        const view = host.querySelector<HTMLElement>('[data-editor-theme-type="dark"]')
        expect(view?.style.getPropertyValue('--editor-background')).toBe('#111111')
      },
      { timeout: 10_000 },
    )
    await owner.awaitIdleFence()
    const parseEditCountBeforeSwitches = rpcTypes.filter(
      (type) => type === 'parse' || type === 'edit',
    ).length

    // Switch red -> blue: 0 parse/edit RPCs
    selection = { format: 'vscode', theme: 'blue' }
    notify()
    await vi.waitFor(
      () => {
        const view = host.querySelector<HTMLElement>('[data-editor-theme-type="dark"]')
        expect(view?.style.getPropertyValue('--editor-background')).toBe('#0a1428')
      },
      { timeout: 10_000 },
    )

    // Switch blue -> editor palette: clears provider chrome back to editor palette
    selection = { format: 'editor' }
    notify()
    await vi.waitFor(
      () => {
        const view = host.querySelector<HTMLElement>('[data-editor-theme-type]')
        expect(view?.style.getPropertyValue('--editor-background')).not.toBe('#0a1428')
      },
      { timeout: 10_000 },
    )

    // Switch editor -> light -> failed theme (keeps light intact!) -> red: STILL 0 parse/edit RPCs!
    selection = { format: 'vscode', theme: 'light' }
    notify()
    const lightBg = importVscodeTheme(githubLight).backgroundColor
    await vi.waitFor(
      () => {
        const view = host.querySelector<HTMLElement>('[data-editor-theme-type="light"]')
        expect(view?.style.getPropertyValue('--editor-background')).toBe(lightBg)
      },
      { timeout: 10_000 },
    )

    failTheme = true
    selection = { format: 'vscode', theme: 'red' }
    notify()
    await owner.awaitIdleFence()
    // Previous complete paint stays intact on resolver failure.
    expect(
      host
        .querySelector<HTMLElement>('[data-editor-theme-type="light"]')
        ?.style.getPropertyValue('--editor-background'),
    ).toBe(lightBg)
    expect(displayedHighlightColors(host).ranges).toBeGreaterThan(0)

    // Recover to valid red theme with 0 reparses.
    failTheme = false
    notify()
    await vi.waitFor(
      () => {
        const view = host.querySelector<HTMLElement>('[data-editor-theme-type="dark"]')
        expect(view?.style.getPropertyValue('--editor-background')).toBe('#111111')
      },
      { timeout: 10_000 },
    )
    expect(rpcTypes.filter((type) => type === 'parse' || type === 'edit').length).toBe(
      parseEditCountBeforeSwitches,
    )
  }, 30_000)

  it('settles plain on initial theme resolver failure and recolors on later valid theme with 0 reparses', async () => {
    const rpcTypes: string[] = []
    const owner = createTreeSitterWorkerOwner({
      workerFactory: () => {
        const worker = new Worker(
          new URL('../src/treeSitter/treeSitter.worker.ts', import.meta.url),
          { type: 'module' },
        )
        const originalPost = worker.postMessage.bind(worker)
        vi.spyOn(worker, 'postMessage').mockImplementation((message: TreeSitterWorkerRequest) => {
          rpcTypes.push(message.payload.type)
          originalPost(message)
        })
        return worker
      },
    })
    owners.push(owner)

    let failTheme = true
    const listeners = new Set<() => void>()
    const provider = makeProvider(
      owner,
      {
        current: () => ({ format: 'vscode', theme: 'red' }),
        resolveTheme: async () => {
          if (failTheme) throw new Error('initial theme network error')
          return makeTheme('red', '#ff1122', '#191919', '#eeeeee')
        },
        onThemeChanged: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      ['typescript'],
    )

    const host = mountHost()
    const tsLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!
    const editor = new Editor(host, {
      plugins: [createTreeSitterLanguagePlugin([tsLang], { provider })],
    })
    cleanups.push(() => editor.dispose())

    editor.setText('const ok = 1\n', { languageId: 'typescript' })
    await vi.waitFor(
      () => {
        expect(editor.getState().initialHighlightStatus).toBe('plain')
      },
      { timeout: 10_000 },
    )
    await owner.awaitIdleFence()
    const parsesAfterInitial = rpcTypes.filter((type) => type === 'parse').length
    expect(parsesAfterInitial).toBe(1)

    // Subsequent valid theme recolors the resident snapshot with 0 reparses!
    failTheme = false
    for (const listener of listeners) listener()
    await vi.waitFor(
      () => {
        const view = host.querySelector<HTMLElement>('[data-editor-theme-type="dark"]')
        expect(view?.style.getPropertyValue('--editor-background')).toBe('#191919')
        expect(displayedHighlightColors(host).ranges).toBeGreaterThan(0)
      },
      { timeout: 10_000 },
    )
    expect(rpcTypes.filter((type) => type === 'parse').length).toBe(parsesAfterInitial)
  }, 25_000)

  it('refreshes oversized lines across maxTokenizationLineLength edits via invalidationPolicy: all and keeps hasError typing O(viewport)', async () => {
    const owner = createTreeSitterWorkerOwner({ maxTokenizationLineLength: () => 40 })
    owners.push(owner)
    const theme = makeTheme('edit-dark', '#ff3344', '#101010', '#eeeeee')
    const provider = makeProvider(
      owner,
      {
        current: () => ({ format: 'vscode', theme: 'edit-dark' }),
        resolveTheme: async () => theme,
        maxTokenizationLineLength: () => 40,
      },
      ['typescript'],
    )

    const host = mountHost()
    const tsLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!
    const editor = new Editor(host, {
      plugins: [createTreeSitterLanguagePlugin([tsLang], { provider })],
    })
    cleanups.push(() => editor.dispose())

    editor.setText('const x = 1\nconst y = 2\n', { languageId: 'typescript' })
    await vi.waitFor(
      () => {
        expect(editor.getState().initialHighlightStatus).toBe('painted')
        expect(owner.inspect().untokenizedLines).toBe(0)
      },
      { timeout: 10_000 },
    )

    // Append spaces at the end of line 0 to push its length over 40 -> whole line becomes plain.
    editor.edit([{ from: 11, to: 11, text: ' '.repeat(35) }])
    await vi.waitFor(
      () => {
        expect(owner.inspect().untokenizedLines).toBe(1)
      },
      { timeout: 10_000 },
    )

    // Split line 0 back below 40 -> untokenizedLines returns to 0 and syntax colors return.
    editor.edit([{ from: 11, to: 46, text: '\n// short' }])
    await vi.waitFor(
      () => {
        expect(owner.inspect().untokenizedLines).toBe(0)
      },
      { timeout: 10_000 },
    )

    // Unfinished syntax-error keystrokes (`hasError === true`) followed by closing tokens keep viewport painted.
    editor.edit([{ from: 0, to: 0, text: 'const broken = (\n' }])
    await owner.awaitIdleFence()
    expect(displayedHighlightColors(host).ranges).toBeGreaterThan(0)
    editor.edit([{ from: 16, to: 16, text: '1)' }])
    await owner.awaitIdleFence()
    expect(displayedHighlightColors(host).ranges).toBeGreaterThan(0)
  }, 25_000)

  it('completes records-only queryStructuralRange on Markdown while resolveTheme is held indefinitely', async () => {
    const backend = new TreeSitterWorkerClient()
    cleanups.push(() => {
      void backend.dispose()
    })
    const registry = new TreeSitterLanguageRegistry()
    for (const id of ['markdown', 'typescript']) {
      const entry = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((item) => item.id === id)
      if (entry) registry.registerLanguage(entry)
    }

    const heldTheme = createDeferred<VscodeTheme>()
    const themeController = createTreeSitterThemeController({
      current: () => ({ format: 'vscode', theme: 'held' }),
      resolveTheme: () => heldTheme.promise,
    })
    cleanups.push(() => themeController.dispose())

    const markdown =
      '# Title\n\nVisit [Singapore](https://singapore.shaulavo.dev) now.\n\n```ts\nconst a = 1\n```\n'
    const doc = createTreeDocument({
      documentId: 'records.md',
      languageId: 'markdown',
      languageResolver: registry,
      backend,
      syntaxMode: 'range',
      includeHighlights: true,
      themeController,
      text: markdown,
    })

    // Initial parse in range mode is parseOnly (never blocks on resolveTheme).
    await doc.run()

    // PR #227 seam: records-only queryStructuralRange completes while resolveTheme stays held indefinitely.
    const structuralRange = await doc.runtime.queryStructuralRange({
      startIndex: 0,
      endIndex: markdown.length,
    })
    expect(structuralRange.records?.languageId).toBe('markdown')
    expect(structuralRange.records?.data.length).toBeGreaterThan(0)
    expect(structuralRange.theme).toBeUndefined()
  }, 25_000)

  it('produces window-invariant tokens across HTML, pure Markdown, moved MDX fences, MDX, JSON [5,7), and CRLF/BOM/surrogates', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = makeProvider(
      owner,
      {
        current: () => ({ format: 'vscode', theme: 'github-dark' }),
        resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
      },
      ['html', 'javascript', 'css', 'markdown', 'mdx', 'typescript', 'json', 'c'],
    )

    const assertWindowEquivalence = async (
      documentId: string,
      languageId: string,
      text: string,
      windows: readonly EditorSyntaxRange[],
    ) => {
      const buffer = createEditorTextBuffer(text)
      const fullAnalysis = createEditorDocumentAnalysis({
        buffer,
        documentId: `full-${documentId}`,
      })
      cleanups.push(() => fullAnalysis.dispose())
      const fullSession = fullAnalysis.borrowStructural({
        provider,
        languageId,
        includeHighlights: true,
        syntaxMode: 'full',
      })!
      cleanups.push(() => fullSession.dispose())
      const fullResult = await fullSession.refresh(buffer.getTextSnapshot())
      const fullTokens = toEditorTokenStore(fullResult.tokens).toTokens()

      const rangeAnalysis = createEditorDocumentAnalysis({
        buffer,
        documentId: `range-${documentId}`,
      })
      cleanups.push(() => rangeAnalysis.dispose())
      const rangeSession = rangeAnalysis.borrowStructural({
        provider,
        languageId,
        includeHighlights: true,
        syntaxMode: 'range',
      })!
      cleanups.push(() => rangeSession.dispose())
      await rangeSession.refresh(buffer.getTextSnapshot())

      for (const win of windows) {
        const rangeResult = await rangeSession.queryRange(win)
        const expected = sliceTokensToWindow(fullTokens, win)
        const actual = sliceTokensToWindow(toEditorTokenStore(rangeResult.tokens).toTokens(), win)
        expect(actual, `${documentId} [${win.startIndex}, ${win.endIndex})`).toEqual(expected)
      }
    }

    // 1. HTML with <script>/<style>: root-only slice vs injection-crossing slice
    const html =
      '<div><p class="hi">Hello</p></div>\n<script>const x = 42;</script>\n<style>.hi { color: red; }</style>\n'
    await assertWindowEquivalence('multi.html', 'html', html, [
      { startIndex: 0, endIndex: 35 },
      { startIndex: 10, endIndex: 66 },
      { startIndex: 35, endIndex: html.length },
    ])

    // 2. Pure Markdown without fences (layers.length === 0)
    const pureMd = '# Heading\n\nSome **bold** and *italic* text with `inline` code.\n'
    await assertWindowEquivalence('pure.md', 'markdown', pureMd, [
      { startIndex: 0, endIndex: 20 },
      { startIndex: 11, endIndex: pureMd.length },
    ])

    // 3. Markdown WITH an mdx fence + ts fence
    const mdWithMdx =
      '# Doc\n\n```mdx\n## Sub\n\nexport const n = 1\n```\n\n```ts\nconst y = 2\n```\n'
    await assertWindowEquivalence('with-mdx.md', 'markdown', mdWithMdx, [
      { startIndex: 0, endIndex: 30 },
      { startIndex: 14, endIndex: 55 },
      { startIndex: 45, endIndex: mdWithMdx.length },
    ])

    // 4. Moved unchanged MDX fence in Markdown (insert lines ABOVE the fence -> shifted offset/row!)
    const movedBuffer = createEditorTextBuffer(mdWithMdx)
    const movedView = createEditorBufferSession(movedBuffer)
    const movedAnalysis = createEditorDocumentAnalysis({
      buffer: movedBuffer,
      documentId: 'moved-mdx.md',
    })
    cleanups.push(() => movedAnalysis.dispose())
    const movedSession = movedAnalysis.borrowStructural({
      provider,
      languageId: 'markdown',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => movedSession.dispose())
    await movedSession.refresh(movedBuffer.getTextSnapshot())
    // Insert lines above the unchanged MDX fence so its coordinates shift cleanly
    movedView.applyEdits([{ from: 0, to: 0, text: '# Inserted line 1\n\nInserted line 2\n\n' }])
    const shiftedResult = await movedSession.refresh(movedBuffer.getTextSnapshot())

    const freshMovedBuf = createEditorTextBuffer(movedBuffer.materializeFullText())
    const freshMovedAnalysis = createEditorDocumentAnalysis({
      buffer: freshMovedBuf,
      documentId: 'fresh-moved-mdx.md',
    })
    cleanups.push(() => freshMovedAnalysis.dispose())
    const freshMovedSession = freshMovedAnalysis.borrowStructural({
      provider,
      languageId: 'markdown',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => freshMovedSession.dispose())
    const freshMovedResult = await freshMovedSession.refresh(freshMovedBuf.getTextSnapshot())
    expect(toEditorTokenStore(shiftedResult.tokens).toTokens()).toEqual(
      toEditorTokenStore(freshMovedResult.tokens).toTokens(),
    )
    expect(shiftedResult.folds).toEqual(freshMovedResult.folds)

    // 5. Root MDX with and without fences
    const mdxDoc = 'import { Box } from "./box"\n\n# Title\n\n```ts\nconst v = 9\n```\n'
    await assertWindowEquivalence('root.mdx', 'mdx', mdxDoc, [
      { startIndex: 0, endIndex: 35 },
      { startIndex: 29, endIndex: mdxDoc.length },
    ])

    // 6. JSON {"a":12} window [5, 7)
    await assertWindowEquivalence('tiny.json', 'json', '{"a":12}', [{ startIndex: 5, endIndex: 7 }])

    // 7. CRLF + BOM + surrogate pairs
    const crlfBom = '\uFEFFconst emoji = "😀🚀";\r\nconst next = 42;\r\n'
    await assertWindowEquivalence('bom-crlf.ts', 'typescript', crlfBom, [
      { startIndex: 0, endIndex: 23 },
      { startIndex: 15, endIndex: crlfBom.length },
    ])
  }, 40_000)

  it('survives grammar replacement and disposal during active VS Code range queries without leaks', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const tsLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!
    const provider = makeProvider(
      owner,
      {
        current: () => ({ format: 'vscode', theme: 'github-dark' }),
        resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
      },
      ['typescript'],
    )

    const buffer = createEditorTextBuffer('export const a = 1;\n'.repeat(2_000))
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'race.ts' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'range',
    })!
    cleanups.push(() => session.dispose())
    await session.refresh(buffer.getTextSnapshot())

    // Fire range query and concurrently replace the typescript grammar.
    const loadedTs = await tsLang.load!()
    const inflight = session.queryRange({ startIndex: 0, endIndex: 10_000 }).catch(() => null)
    const replaced = provider.registerLanguage(
      {
        id: 'typescript',
        aliases: ['ts'],
        extensions: ['.ts'],
        filenames: [],
        wasmUrl: loadedTs.wasmUrl,
        highlightQuerySource: `${loadedTs.highlightQuerySource}\n; replacement-ts-v2\n`,
      },
      { replace: true },
    )
    cleanups.push(() => replaced.dispose())
    await inflight

    // Subsequent refresh & query recovers cleanly.
    await session.refresh(buffer.getTextSnapshot())
    const afterReplace = await session.queryRange({ startIndex: 0, endIndex: 200 })
    expect(toEditorTokenStore(afterReplace.tokens).toTokens().length).toBeGreaterThan(0)

    // Dispose during an in-flight range query leaves zero leaked snapshots/reads.
    const doomed = session.queryRange({ startIndex: 1_000, endIndex: 12_000 }).catch(() => null)
    session.dispose()
    analysis.dispose()
    await doomed
    await owner.awaitIdleFence()
    const retention = await owner.inspectRetention()
    expect(retention).toMatchObject({
      documentCount: 0,
      snapshotCount: 0,
      treeCount: 0,
      source: { documentCount: 0, readCount: 0, pinCount: 0, sourceUnits: 0 },
    })
  }, 30_000)

  it('recovers cleanly on full-mode Markdown incremental edit after >32 themes evict the cached theme', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const base = makeProvider(owner, undefined, ['markdown', 'typescript'])
    const mdTheme = makeTheme('md-evict-target', '#ff2244')
    const mdProvider = base.withTheme({
      current: () => ({ format: 'vscode', theme: 'md-evict-target' }),
      peekTheme: () => mdTheme,
      resolveTheme: async () => mdTheme,
    })
    cleanups.push(() => {
      void mdProvider.dispose()
    })

    const buffer = createEditorTextBuffer('# Title\n\n```ts\nconst a = 1\n```\n')
    const view = createEditorBufferSession(buffer)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'evict.md' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowStructural({
      provider: mdProvider,
      languageId: 'markdown',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => session.dispose())
    const first = await session.refresh(buffer.getTextSnapshot())
    expect(toEditorTokenStore(first.tokens).toTokens().length).toBeGreaterThan(0)

    // Load 35 distinct themes to evict 'md-evict-target' from the worker's 32-entry LRU!
    for (let i = 0; i < 35; i += 1) {
      const hex = `#${((i * 7 + 16) % 256).toString(16).padStart(2, '0')}55aa`
      const t = makeTheme(`evictor-${i}`, hex)
      const p = base.withTheme({
        current: () => ({ format: 'vscode', theme: `evictor-${i}` }),
        peekTheme: () => t,
        resolveTheme: async () => t,
      })
      const b = createEditorTextBuffer(`const n${i} = ${i}\n`)
      const a = createEditorDocumentAnalysis({ buffer: b, documentId: `e${i}.ts` })
      const s = a.borrowStructural({
        provider: p,
        languageId: 'typescript',
        includeHighlights: true,
        syntaxMode: 'full',
      })!
      await s.refresh(b.getTextSnapshot())
      s.dispose()
      a.dispose()
      await p.dispose()
    }

    // Incremental Markdown edit triggers ID-only missing-theme BEFORE snapshot mutation, then retries inline!
    const idx = buffer.materializeFullText().indexOf('1')
    view.applyEdits([{ from: idx, to: idx + 1, text: '99' }])
    const edited = await session.refresh(buffer.getTextSnapshot())
    const tokens = toEditorTokenStore(edited.tokens).toTokens()
    const constIdx = buffer.materializeFullText().indexOf('const')
    expect(
      tokens
        .find((token) => token.start <= constIdx && token.end >= constIdx + 5)
        ?.style.color?.toLowerCase(),
    ).toBe('#ff2244')
  }, 40_000)

  it('enforces chunk-safe predicate-read budget (24,576 units pass; >32,768 units degrade cleanly)', async () => {
    const owner = createTreeSitterWorkerOwner({ maxTokenizationLineLength: () => 100_000 })
    owners.push(owner)
    const jsonLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'json')!
    const loadedJson = await jsonLang.load!()
    const customLang = {
      id: 'predicate-budget-lang',
      aliases: [],
      extensions: [],
      filenames: [],
      wasmUrl: loadedJson.wasmUrl,
      highlightQuerySource: '((string) @string (#eq? @string "never-matches"))\n(number) @number\n',
    }
    const provider = makeProvider(
      owner,
      {
        current: () => ({ format: 'vscode', theme: 'budget-dark' }),
        resolveTheme: async () => makeTheme('budget-dark', '#ff4444'),
        maxTokenizationLineLength: () => 100_000,
      },
      [],
    )
    provider.registerLanguage(customLang, { replace: true })

    // 24,576-unit string (six 4,096-unit chunks) stays within 32,768-unit predicate budget!
    const okText = `{"k":"${'a'.repeat(24_000)}","n":42}`
    const okBuf = createEditorTextBuffer(okText)
    const okAnalysis = createEditorDocumentAnalysis({ buffer: okBuf, documentId: 'ok.pbl' })
    cleanups.push(() => okAnalysis.dispose())
    const okSession = okAnalysis.borrowStructural({
      provider,
      languageId: 'predicate-budget-lang',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => okSession.dispose())
    const okResult = await okSession.refresh(okBuf.getTextSnapshot())
    expect(okResult.degraded).toBeNull()
    const numIdx = okText.indexOf('42')
    expect(
      toEditorTokenStore(okResult.tokens)
        .toTokens()
        .find((token) => token.start <= numIdx && token.end >= numIdx + 2)
        ?.style.color?.toLowerCase(),
    ).toBe('#f0b860')

    // >32,768-unit string exceeds single-predicate budget -> degrades cleanly with optional-phase-failed and zero leaks!
    const hugeText = `{"k":"${'b'.repeat(40_000)}","n":42}`
    const hugeBuf = createEditorTextBuffer(hugeText)
    const hugeAnalysis = createEditorDocumentAnalysis({ buffer: hugeBuf, documentId: 'huge.pbl' })
    cleanups.push(() => hugeAnalysis.dispose())
    const hugeSession = hugeAnalysis.borrowStructural({
      provider,
      languageId: 'predicate-budget-lang',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => hugeSession.dispose())
    const hugeResult = await hugeSession.refresh(hugeBuf.getTextSnapshot())
    expect(hugeResult.degraded?.kind).toBe('optional-phase-failed')
    expect(toEditorTokenStore(hugeResult.tokens).toTokens().length).toBeGreaterThan(0)
  }, 30_000)

  it('preserves raw captures across fully masked slices while keeping long-line masking confined to paint', async () => {
    const owner = createTreeSitterWorkerOwner({ maxTokenizationLineLength: () => 512 })
    owners.push(owner)
    const jsonLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'json')!
    const loadedJson = await jsonLang.load!()
    // Custom fallback language (no builtin ScopeCompat pack) using JSON grammar with no predicates.
    const fallbackJson = {
      id: 'fallback-masked-json',
      aliases: [],
      extensions: [],
      filenames: [],
      wasmUrl: loadedJson.wasmUrl,
      highlightQuerySource: '(string) @string\n(number) @number\n',
    }
    const provider = makeProvider(
      owner,
      {
        current: () => ({ format: 'vscode', theme: 'mask-dark' }),
        resolveTheme: async () => makeTheme('mask-dark', '#ff4444'),
        maxTokenizationLineLength: () => 512,
      },
      [],
    )
    provider.registerLanguage(fallbackJson, { replace: true })

    // Line 1 is a 10,000-char JSON string spanning Slice 0 [0, 8192) completely (masked);
    // Line 2 is a short number in Slice 1 [8192, ...) (unmasked, populates fallback reuse).
    const text = `["${'a'.repeat(10_000)}",\n42]\n`
    const buffer = createEditorTextBuffer(text)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'masked-captures.json' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowStructural({
      provider,
      languageId: 'fallback-masked-json',
      includeHighlights: true,
      includeCaptures: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => session.dispose())

    const result = await session.refresh(buffer.getTextSnapshot())
    expect(result.degraded).toBeNull()

    // Raw captures MUST include BOTH @string from masked Slice 0 AND @number from Slice 1.
    const captureNames = result.captures.map((capture) => capture.captureName)
    expect(captureNames).toContain('string')
    expect(captureNames).toContain('number')

    // Paint tokens keep long-line masking confined to paint (line 1 plain, line 2 colored).
    const tokens = toEditorTokenStore(result.tokens).toTokens()
    const numOffset = text.indexOf('42')
    const line1Token = tokens.find((token) => token.start <= 5 && token.end >= 6)
    const line2Token = tokens.find(
      (token) => token.start <= numOffset && token.end >= numOffset + 2,
    )
    expect(line1Token?.style.color?.toLowerCase()).toBe('#e2e6ec')
    expect(line2Token?.style.color?.toLowerCase()).toBe('#f0b860')
  }, 30_000)

  it('admits full-mode structure when warm peekTheme lacks a name and recovers cleanly on valid theme switch', async () => {
    let parseCount = 0
    const owner = createTreeSitterWorkerOwner({
      workerFactory: () => {
        const worker = new Worker(
          new URL('../src/treeSitter/treeSitter.worker.ts', import.meta.url),
          { type: 'module' },
        )
        const originalPost = worker.postMessage.bind(worker)
        vi.spyOn(worker, 'postMessage').mockImplementation((message: TreeSitterWorkerRequest) => {
          if (message.payload.type === 'parse') parseCount += 1
          originalPost(message)
        })
        return worker
      },
    })
    owners.push(owner)

    let activeTheme: 'nameless' | 'valid' = 'nameless'
    const listeners = new Set<() => void>()
    const nameless: VscodeTheme = {
      type: 'dark',
      colors: { 'editor.background': '#101010', 'editor.foreground': '#eeeeee' },
      tokenColors: [{ scope: 'keyword', settings: { foreground: '#ff0000' } }],
    }
    const valid = makeTheme('valid-dark', '#22cc88')
    const tsLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!
    const provider = makeProvider(
      owner,
      {
        current: () => ({ format: 'vscode', theme: activeTheme }),
        peekTheme: (id) => (id === 'nameless' ? nameless : valid),
        resolveTheme: async (id) => (id === 'nameless' ? nameless : valid),
        onThemeChanged: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      ['typescript'],
    )

    const host = mountHost()
    const editor = new Editor(host, {
      plugins: [createTreeSitterLanguagePlugin([tsLang], { provider })],
    })
    cleanups.push(() => editor.dispose())
    editor.setText('export const answer = 42\n', { languageId: 'typescript' })

    // Structure MUST be admitted (parseCount > 0) and initial highlight settles plain without hanging!
    await vi.waitFor(
      () => {
        expect(parseCount).toBeGreaterThan(0)
        expect(editor.getState().initialHighlightStatus).toBe('plain')
      },
      { timeout: 15_000 },
    )
    const parsesAfterOpen = parseCount

    // Switching to a valid theme recolors the resident snapshot with zero extra parses.
    activeTheme = 'valid'
    for (const listener of listeners) listener()
    await vi.waitFor(
      () => {
        const painted = displayedHighlightColors(host)
        expect(painted.colors.some((color) => color.includes('34, 204, 136'))).toBe(true)
      },
      { timeout: 15_000 },
    )
    expect(parseCount).toBe(parsesAfterOpen)
  }, 30_000)

  it('enforces fallback capture caps on masked gap slices when raw captures are requested', async () => {
    const owner = createTreeSitterWorkerOwner({ maxTokenizationLineLength: () => 512 })
    owners.push(owner)
    const jsonLang = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'json')!
    const loadedJson = await jsonLang.load!()
    // Five capture rules on `(number)` exceed FALLBACK_SLICE_CAPTURE_CAP (16,384) inside one 8,192-unit slice!
    const denseFallbackJson = {
      id: 'fallback-dense-masked-json',
      aliases: [],
      extensions: [],
      filenames: [],
      wasmUrl: loadedJson.wasmUrl,
      highlightQuerySource:
        '(number) @number\n(number) @constant\n(number) @constant.numeric\n(number) @variable\n(number) @keyword\n',
    }
    const provider = makeProvider(
      owner,
      {
        current: () => ({ format: 'vscode', theme: 'cap-dark' }),
        resolveTheme: async () => makeTheme('cap-dark', '#ff4444'),
        maxTokenizationLineLength: () => 512,
      },
      [],
    )
    provider.registerLanguage(denseFallbackJson, { replace: true })

    // Line 1 is a 10,001-unit masked line of `,1` pairs (4,096+ numbers in Slice 0 => >20,480 raw captures);
    // Line 2 is a short unmasked number in Slice 1 that triggers fallback reuse.
    const denseLine = `[${Array.from({ length: 5_000 }, () => '1').join(',')},`
    const text = `${denseLine}\n42]\n`
    const buffer = createEditorTextBuffer(text)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'dense-masked.json' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowStructural({
      provider,
      languageId: 'fallback-dense-masked-json',
      includeHighlights: true,
      includeCaptures: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => session.dispose())

    const result = await session.refresh(buffer.getTextSnapshot())
    expect(result.degraded?.kind).toBe('optional-phase-failed')
    expect(result.captures.length).toBeLessThanOrEqual(16_384)
    expect(result.captures.some((capture) => capture.captureName === 'number')).toBe(true)

    // All-masked variant (closing `]` on the single masked line -> empty reuse list) MUST ALSO
    // route through the shared bounded collector instead of emitting 25,000 captures in one pass!
    const allMaskedText = `[${Array.from({ length: 5_000 }, () => '1').join(',')}]`
    const allMaskedBuffer = createEditorTextBuffer(allMaskedText)
    const allMaskedAnalysis = createEditorDocumentAnalysis({
      buffer: allMaskedBuffer,
      documentId: 'all-masked-dense.json',
    })
    cleanups.push(() => allMaskedAnalysis.dispose())
    const allMaskedSession = allMaskedAnalysis.borrowStructural({
      provider,
      languageId: 'fallback-dense-masked-json',
      includeHighlights: true,
      includeCaptures: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => allMaskedSession.dispose())
    const allMaskedResult = await allMaskedSession.refresh(allMaskedBuffer.getTextSnapshot())
    expect(allMaskedResult.degraded?.kind).toBe('optional-phase-failed')
    expect(allMaskedResult.captures.length).toBeLessThanOrEqual(16_384)
  }, 30_000)

  it('drives a real themed flattenDocumentRange on 2,048 offscreen fences and combined ranges with zero linear scans', async () => {
    const tsContribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find(
      (entry) => entry.id === 'typescript',
    )!
    const descriptor = await resolveTreeSitterLanguageContribution(tsContribution)
    __treeSitterWorkerInternalsForTests.registerLanguages([descriptor])
    const runtime = await ensureRuntime('typescript')

    const snippet = 'export const visible = 42;\n'
    const prefixLines = 250_100
    const visibleStart = prefixLines * 2
    const visibleEnd = visibleStart + snippet.length
    const sourceText = ' \n'.repeat(prefixLines) + snippet + '\n'
    const tree = runtime.parser.parse(sourceText, null, {
      includedRanges: [
        {
          startIndex: visibleStart,
          endIndex: visibleEnd,
          startPosition: { row: prefixLines, column: 0 },
          endPosition: { row: prefixLines + 1, column: 0 },
        },
      ],
    })!
    cleanups.push(() => {
      tree.delete()
    })

    const point = { row: 0, column: 0 }
    const offscreenCount = 2_048
    const mdLayers: ParsedLayer[] = []
    const combinedRanges: ParsedLayer['ranges'][number][] = []
    for (let i = 0; i < offscreenCount; i += 1) {
      const base = i < offscreenCount / 2 ? i * 100 : 700_000 + i * 100
      mdLayers.push({
        id: `fence-${i}`,
        key: `fence-${i}`,
        kind: 'injection',
        parentId: 'markdown',
        parentLanguageId: 'markdown',
        languageId: 'typescript',
        depth: 1,
        tree,
        ranges: [
          { startIndex: base, endIndex: base + 40, startPosition: point, endPosition: point },
        ],
      })
      combinedRanges.push({
        startIndex: base + 50,
        endIndex: base + 90,
        startPosition: point,
        endPosition: point,
      })
    }
    combinedRanges.push({
      startIndex: visibleStart,
      endIndex: visibleEnd,
      startPosition: { row: prefixLines, column: 0 },
      endPosition: { row: prefixLines + 1, column: 0 },
    })
    const combinedLayer: ParsedLayer = {
      id: 'combined-visible',
      key: 'combined-visible',
      kind: 'combined-injection',
      parentId: 'markdown',
      parentLanguageId: 'markdown',
      languageId: 'typescript',
      depth: 1,
      tree,
      ranges: combinedRanges,
    }
    mdLayers.push(combinedLayer)

    const buffer = createEditorTextBuffer(sourceText)
    const textSnapshot = buffer.getTextSnapshot()
    const source: ParsedDocument['source'] = {
      read: {
        identity: {
          documentId: 'locality.md',
          documentGeneration: 1,
          endpointGeneration: 1,
          registrationId: 1,
        },
        point: { segment: 'locality', revision: 1, textVersion: 1 },
        text: textSnapshot,
        isValid: () => true,
        retain: () => source.read,
        dispose: () => undefined,
      },
      length: sourceText.length,
      retain: () => source,
      dispose: () => undefined,
    }

    const mdDoc: ParsedDocument = {
      readOnly: false,
      snapshotVersion: 1,
      languageId: 'markdown',
      source,
      layers: mdLayers,
      degraded: [],
      missingLanguages: [],
      size: sourceText.length,
      lastUsed: 1,
    }
    ensureLayerRangeIndex(mdDoc)

    let layerReads = 0
    let combinedRangeReads = 0
    const trackedLayers = new Proxy(mdLayers, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) layerReads += 1
        return Reflect.get(target, prop, receiver)
      },
    })
    const trackedRanges = new Proxy(combinedRanges, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) combinedRangeReads += 1
        return Reflect.get(target, prop, receiver)
      },
    })
    ;(mdDoc as { layers: readonly ParsedLayer[] }).layers = trackedLayers
    ;(combinedLayer as { ranges: ParsedLayer['ranges'] }).ranges = trackedRanges

    const theme = makeTheme('locality-dark', '#ff4444')
    const context = { flag: null, startedAt: performance.now(), budgetMs: 60_000 }
    const resolvedTheme = await __treeSitterWorkerInternalsForTests.prepareRequestTheme(
      {
        themeRevision: computeVscodeThemeRevision(theme),
        themeName: 'locality-dark',
        themeRegistration: theme,
        maxLineLength: 20_000,
      },
      true,
      'full',
      false,
      context,
    )
    expect(resolvedTheme.kind).toBe('ready')
    try {
      const viewport = { startIndex: 500_000, endIndex: 504_096 }
      const flattened = await __treeSitterWorkerInternalsForTests.flattenDocumentRange(
        mdDoc,
        context,
        {
          range: viewport,
          includeHighlights: true,
          includeCaptures: true,
          pacing: { isCurrent: () => true, resumedAt: performance.now() },
          theme: resolvedTheme.kind === 'ready' ? resolvedTheme.flatten : undefined,
        },
      )
      expect(flattened.colorReceipt?.status).toBe('colored')
      expect(flattened.tokensPacked?.starts.length ?? 0).toBeGreaterThan(0)
      expect(flattened.captures.length).toBeGreaterThan(0)
      expect(flattened.injections).toEqual([
        {
          parentLanguageId: 'markdown',
          languageId: 'typescript',
          startIndex: 50,
          endIndex: 700_000 + (offscreenCount - 1) * 100 + 90,
        },
      ])
      // Restoring either resolveRootPack's linear layer search OR injectionInfoForLayer's/rangeSlices'
      // linear range scan immediately drives these counters to 2,048+!
      expect(layerReads).toBe(0)
      expect(combinedRangeReads).toBe(0)
    } finally {
      resolvedTheme.release()
    }
  }, 30_000)

  it('degrades optionally on malformed highlight queries during fully masked raw-capture queries', async () => {
    const jsonContribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find(
      (entry) => entry.id === 'json',
    )!
    const resolved = await resolveTreeSitterLanguageContribution(jsonContribution)
    const owner = createTreeSitterWorkerOwner({
      maxTokenizationLineLength: () => 8,
    })
    owners.push(owner)

    const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
    provider.registerLanguage({
      ...resolved,
      id: 'json-malformed-masked',
      aliases: [],
      extensions: [],
      filenames: [],
      highlightQuerySource: '(not_a_real_node) @number',
    })
    const malformedTheme = makeTheme('malformed-dark', '#ff4444')
    const themedProvider = provider.withTheme({
      current: () => ({ format: 'vscode', theme: 'malformed-dark' }),
      peekTheme: () => malformedTheme,
      resolveTheme: async () => malformedTheme,
    })
    const text = `[1, 2, 3, 4, 5, 6, 7, 8]\n`
    const buffer = createEditorTextBuffer(text)
    const analysis = createEditorDocumentAnalysis({
      buffer,
      documentId: 'malformed-masked.json',
    })
    const lease = analysis.borrowStructural({
      provider: themedProvider,
      languageId: 'json-malformed-masked',
      includeHighlights: true,
      includeCaptures: true,
      syntaxMode: 'range',
    })!
    cleanups.push(() => {
      lease.dispose()
      analysis.dispose()
      themedProvider.dispose()
    })

    await lease.refresh(buffer.getTextSnapshot())
    const rangeResult = await lease.queryRange({ startIndex: 0, endIndex: text.length })
    expect(rangeResult.degraded?.kind).toBe('optional-phase-failed')
    expect(rangeResult.captures).toEqual([])
  }, 20_000)

  it('preserves captures crossing viewport start when a combined injection begins after the viewport start in both masked and unmasked themed queries', async () => {
    const jsonContribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find(
      (entry) => entry.id === 'json',
    )!
    const resolvedJson = await resolveTreeSitterLanguageContribution(jsonContribution)
    __treeSitterWorkerInternalsForTests.registerLanguages([
      {
        ...resolvedJson,
        id: 'json-split-container',
        aliases: [],
        extensions: [],
        filenames: [],
        highlightQuerySource: '(array) @container\n(number) @number',
      },
    ])
    const runtime = await ensureRuntime('json-split-container')

    // Split JSON array `[1, 2]` across `[8, 11)` (`[1,`) and `[8215, 8218)` (` 2]`) so the
    // second block lands past the first 8,192-unit color slice, with short lines for the
    // unmasked pass and >8-char lines for the masked pass.
    const gapFiller = 'xxxxxxxxx\n'.repeat(820) + 'xxxx'
    const sourceText = `xxxxxxxx[1,${gapFiller} 2]yyyyyyyy\n`
    expect(sourceText.slice(8, 11)).toBe('[1,')
    expect(sourceText.slice(8215, 8218)).toBe(' 2]')
    const firstRange = {
      startIndex: 8,
      endIndex: 11,
      startPosition: { row: 0, column: 8 },
      endPosition: { row: 0, column: 11 },
    }
    const secondRange = {
      startIndex: 8215,
      endIndex: 8218,
      startPosition: { row: 820, column: 4 },
      endPosition: { row: 820, column: 7 },
    }
    const tree = runtime.parser.parse(sourceText, null, {
      includedRanges: [firstRange, secondRange],
    })!
    cleanups.push(() => {
      tree.delete()
    })

    const buffer = createEditorTextBuffer(sourceText)
    const textSnapshot = buffer.getTextSnapshot()
    const source: ParsedDocument['source'] = {
      read: {
        identity: {
          documentId: 'split-gap.html',
          documentGeneration: 1,
          endpointGeneration: 1,
          registrationId: 1,
        },
        point: { segment: 'split-gap', revision: 1, textVersion: 1 },
        text: textSnapshot,
        isValid: () => true,
        retain: () => source.read,
        dispose: () => undefined,
      },
      length: sourceText.length,
      retain: () => source,
      dispose: () => undefined,
    }
    const combinedLayer: ParsedLayer = {
      id: 'combined-json',
      key: 'combined-json',
      kind: 'combined-injection',
      parentId: 'html-root',
      parentLanguageId: 'html',
      languageId: 'json-split-container',
      depth: 1,
      tree,
      ranges: [firstRange, secondRange],
    }
    const doc: ParsedDocument = {
      readOnly: false,
      snapshotVersion: 1,
      languageId: 'html',
      source,
      layers: [combinedLayer],
      degraded: [],
      missingLanguages: [],
      size: sourceText.length,
      lastUsed: 1,
    }
    ensureLayerRangeIndex(doc)

    const theme = makeTheme('split-gap-dark', '#ff4444')
    const context = { flag: null, startedAt: performance.now(), budgetMs: 60_000 }
    for (const maxLineLength of [8, 20_000]) {
      const resolvedTheme = await __treeSitterWorkerInternalsForTests.prepareRequestTheme(
        {
          themeRevision: computeVscodeThemeRevision(theme),
          themeName: 'split-gap-dark',
          themeRegistration: theme,
          maxLineLength,
        },
        true,
        'full',
        false,
        context,
      )
      expect(resolvedTheme.kind).toBe('ready')
      try {
        // Viewport begins at 11 (in the gap between `[8, 11)` and `[8215, 8218)`), while
        // `@container` starts at 8 and spans to 8218 across both masked and unmasked paths.
        const flattened = await __treeSitterWorkerInternalsForTests.flattenDocumentRange(
          doc,
          context,
          {
            range: { startIndex: 11, endIndex: sourceText.length },
            includeHighlights: true,
            includeCaptures: true,
            pacing: { isCurrent: () => true, resumedAt: performance.now() },
            theme: resolvedTheme.kind === 'ready' ? resolvedTheme.flatten : undefined,
          },
        )
        expect(flattened.captures).toContainEqual(
          expect.objectContaining({
            captureName: 'container',
            startIndex: 8,
            endIndex: 8218,
          }),
        )
        expect(flattened.captures).toContainEqual(
          expect.objectContaining({
            captureName: 'number',
            startIndex: 8216,
            endIndex: 8217,
          }),
        )
      } finally {
        resolvedTheme.release()
      }
    }
  }, 20_000)
})
