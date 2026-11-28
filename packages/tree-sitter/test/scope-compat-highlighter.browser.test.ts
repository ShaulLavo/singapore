import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor, createEditorDocumentAnalysis } from '@singapore-editor/core/editor'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core/document'
import type { VscodeThemeRegistration } from '@singapore-editor/core/rendering'
import githubDark from '@shikijs/themes/github-dark'
import githubLight from '@shikijs/themes/github-light'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '../../tree-sitter-languages/src/catalog.generated'
import {
  createTreeSitterHighlighterPlugin,
  createTreeSitterHighlighterProvider,
  createTreeSitterLanguageRegistry,
  createTreeSitterSyntaxProvider,
  createTreeSitterWorkerOwner,
  flushDefaultTreeSitterProvider,
  treeSitterHighlightLanguageForDocument,
  type TreeSitterWorkerOwner,
} from '../src/index'
import type { TreeSitterWorkerRequest } from '../src/treeSitter/types'

const owners: TreeSitterWorkerOwner[] = []
const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
  await Promise.all(owners.splice(0).map((owner) => owner.dispose()))
})

function makeRegistry() {
  const registry = createTreeSitterLanguageRegistry()
  for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS) {
    registry.registerLanguage(contribution, { replace: true })
  }
  return registry
}

function customTheme(
  name: string,
  keywordColor: string,
  stringColor = '#00AA00',
): VscodeThemeRegistration {
  return {
    name,
    type: 'dark',
    colors: { 'editor.background': '#101010', 'editor.foreground': '#EEEEEE' },
    tokenColors: [
      { scope: ['keyword', 'storage'], settings: { foreground: keywordColor } },
      { scope: ['string'], settings: { foreground: stringColor } },
      { scope: ['comment'], settings: { foreground: '#777777', fontStyle: 'italic' } },
    ],
  }
}

describe('Tree-sitter scope-compat VS Code highlighter', () => {
  it('highlights Wave 1 packs, handles incremental edits, and recolors on theme switch without reparsing', async () => {
    const requestTypes: string[] = []
    const owner = createTreeSitterWorkerOwner({
      workerFactory: () => {
        const worker = new Worker(
          new URL('../src/treeSitter/treeSitter.worker.ts', import.meta.url),
          {
            type: 'module',
          },
        )
        const originalPost = worker.postMessage.bind(worker)
        vi.spyOn(worker, 'postMessage').mockImplementation((message: TreeSitterWorkerRequest) => {
          requestTypes.push(message.payload.type)
          originalPost(message)
        })
        return worker
      },
    })
    owners.push(owner)

    let activeTheme = 'red'
    const listeners = new Set<() => void>()
    const themes: Record<string, VscodeThemeRegistration> = {
      red: customTheme('red', '#FF0000'),
      blue: customTheme('blue', '#0000FF'),
    }

    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: () => activeTheme,
      resolveTheme: async (name) => themes[name]!,
      onThemeChanged: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    })

    const buffer = createEditorTextBuffer('const greeting = "hello 🌍"\n// note\n')
    const view = createEditorBufferSession(buffer)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'sample.ts' })
    cleanups.push(() => analysis.dispose())

    const session = analysis.borrowHighlighter({ provider, languageId: 'typescript' })!
    cleanups.push(() => session.dispose())

    const initial = await session.refresh(buffer.getTextSnapshot())
    const initialTokens = initial.tokens.toTokens()
    expect(initialTokens.find((t) => t.start === 0)?.style.color).toBe('#FF0000')
    expect(initialTokens.some((t) => t.style.color === '#00AA00')).toBe(true)
    expect(initialTokens.some((t) => t.style.fontStyle === 'italic')).toBe(true)
    expect(requestTypes).toContain('highlightOpen')

    // Incremental edit uses highlightEdit
    view.applyEdits([{ from: 0, to: 5, text: 'let' }])
    const edited = await session.refresh(buffer.getTextSnapshot())
    expect(edited.tokens.toTokens().find((t) => t.start === 0)?.style.color).toBe('#FF0000')
    expect(requestTypes).toContain('highlightEdit')

    // Theme switch recolors in-place with highlightRecolor and zero additional highlightOpen
    const opensBefore = requestTypes.filter((t) => t === 'highlightOpen').length
    const notified = new Promise<void>((resolve) => {
      const unsub = session.onDidChangeTheme?.(() => {
        unsub?.()
        resolve()
      })
    })
    activeTheme = 'blue'
    for (const listener of listeners) listener()
    await notified

    const recolored = await session.refresh(buffer.getTextSnapshot())
    expect(recolored.tokens.toTokens().find((t) => t.start === 0)?.style.color).toBe('#0000FF')
    expect(requestTypes).toContain('highlightRecolor')
    expect(requestTypes.filter((t) => t === 'highlightOpen').length).toBe(opensBefore)
  })

  it('highlights non-Wave-1 languages via universal Zed-plus capture fallback and Markdown with fences', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })

    const fixtures = [
      { id: 'main.c', lang: 'c', text: 'int main(void) { return 0; }\n' },
      { id: 'query.sql', lang: 'sql', text: "SELECT id FROM users WHERE name = 'ada';\n" },
      { id: 'doc.md', lang: 'markdown', text: '# Heading\n\n```ts\nconst x = 42\n```\n' },
    ] as const

    for (const fixture of fixtures) {
      const buffer = createEditorTextBuffer(fixture.text)
      const analysis = createEditorDocumentAnalysis({ buffer, documentId: fixture.id })
      cleanups.push(() => analysis.dispose())
      const session = analysis.borrowHighlighter({ provider, languageId: fixture.lang })!
      cleanups.push(() => session.dispose())
      const result = await session.refresh(buffer.getTextSnapshot())
      const tokens = result.tokens.toTokens()
      expect(tokens.length, `${fixture.lang} should emit VS Code styled tokens`).toBeGreaterThan(0)
      const uniqueColors = new Set(tokens.map((token) => token.style.color).filter(Boolean))
      expect(
        uniqueColors.size,
        `${fixture.lang} should distinguish multiple theme colors`,
      ).toBeGreaterThan(1)
    }
  })

  it('works on the plain Editor simple path without a document session', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const host = document.createElement('div')
    host.style.cssText = 'width: 600px; height: 240px;'
    document.body.append(host)
    cleanups.push(() => host.remove())

    const editor = new Editor(host, {
      plugins: [
        createTreeSitterHighlighterPlugin({
          workerOwner: owner,
          languageResolver: makeRegistry(),
          theme: 'github-light',
          resolveTheme: async () => ({ ...githubLight, name: 'github-light' }),
        }),
      ],
    })
    cleanups.push(() => editor.dispose())

    editor.setText('export const answer = 42\n', { languageId: 'typescript' })
    await owner.awaitIdleFence()
    await vi.waitFor(() => {
      expect(editor.getState().initialHighlightStatus).toBe('painted')
    })
  })

  it('recovers exact offsets after an aborted edit that already ran in the worker', async () => {
    let onFirstEditPosted: (() => void) | null = null
    const owner = createTreeSitterWorkerOwner({
      workerFactory: () => {
        const worker = new Worker(
          new URL('../src/treeSitter/treeSitter.worker.ts', import.meta.url),
          { type: 'module' },
        )
        const originalPost = worker.postMessage.bind(worker)
        vi.spyOn(worker, 'postMessage').mockImplementation((message: TreeSitterWorkerRequest) => {
          originalPost(message)
          if (message.payload.type === 'highlightEdit' && onFirstEditPosted) {
            const fire = onFirstEditPosted
            onFirstEditPosted = null
            fire()
          }
        })
        return worker
      },
    })
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'red',
      resolveTheme: async () => customTheme('red', '#FF0000'),
    })

    const buffer = createEditorTextBuffer('const answer = 42\n')
    const view = createEditorBufferSession(buffer)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'abort.ts' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowHighlighter({ provider, languageId: 'typescript' })!
    cleanups.push(() => session.dispose())

    await session.refresh(buffer.getTextSnapshot())

    // Apply `const` -> `let` (-2 chars) and supersede right after `highlightEdit` posts so the
    // worker applies edit 1 while the client drops its reply and sends cumulative edits next.
    view.applyEdits([{ from: 0, to: 5, text: 'let' }])
    const editPosted = new Promise<void>((resolve) => {
      onFirstEditPosted = resolve
    })
    const first = session.refresh(buffer.getTextSnapshot()).catch(() => undefined)
    await editPosted
    view.applyEdits([{ from: 13, to: 15, text: '99' }])
    const secondSnap = buffer.getTextSnapshot()
    const finalText = secondSnap.readRange(0, secondSnap.length)
    expect(finalText).toBe('let answer = 99\n')
    const afterAbort = await session.refresh(secondSnap)
    await first

    // Compare against a fresh parse of the exact same text.
    const freshBuffer = createEditorTextBuffer(finalText)
    const freshAnalysis = createEditorDocumentAnalysis({
      buffer: freshBuffer,
      documentId: 'fresh.ts',
    })
    cleanups.push(() => freshAnalysis.dispose())
    const freshSession = freshAnalysis.borrowHighlighter({ provider, languageId: 'typescript' })!
    cleanups.push(() => freshSession.dispose())
    const fresh = await freshSession.refresh(freshBuffer.getTextSnapshot())

    expect(afterAbort.tokens.toTokens()).toEqual(fresh.tokens.toTokens())
  })

  it('keeps open packs alive when unrelated grammars register on the same worker', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'red',
      resolveTheme: async () => customTheme('red', '#FF0000'),
    })

    const ts1Buffer = createEditorTextBuffer('const first = 1\n')
    const ts1View = createEditorBufferSession(ts1Buffer)
    const ts1Analysis = createEditorDocumentAnalysis({ buffer: ts1Buffer, documentId: 'one.ts' })
    cleanups.push(() => ts1Analysis.dispose())
    const ts1Session = ts1Analysis.borrowHighlighter({ provider, languageId: 'typescript' })!
    cleanups.push(() => ts1Session.dispose())
    await ts1Session.refresh(ts1Buffer.getTextSnapshot())

    // Highlight an unrelated grammar (C), which registers a new language on the worker.
    const cBuffer = createEditorTextBuffer('int main(void) { return 0; }\n')
    const cAnalysis = createEditorDocumentAnalysis({ buffer: cBuffer, documentId: 'main.c' })
    cleanups.push(() => cAnalysis.dispose())
    const cSession = cAnalysis.borrowHighlighter({ provider, languageId: 'c' })!
    cleanups.push(() => cSession.dispose())
    await cSession.refresh(cBuffer.getTextSnapshot())

    // Open a second TS document, then incrementally edit the first TS document.
    const ts2Buffer = createEditorTextBuffer('const second = 2\n')
    const ts2Analysis = createEditorDocumentAnalysis({ buffer: ts2Buffer, documentId: 'two.ts' })
    cleanups.push(() => ts2Analysis.dispose())
    const ts2Session = ts2Analysis.borrowHighlighter({ provider, languageId: 'typescript' })!
    cleanups.push(() => ts2Session.dispose())
    await ts2Session.refresh(ts2Buffer.getTextSnapshot())

    ts1View.applyEdits([{ from: 0, to: 5, text: 'let' }])
    const edited = await ts1Session.refresh(ts1Buffer.getTextSnapshot())
    expect(edited.tokens.toTokens().find((token) => token.start === 0)?.style.color).toBe('#FF0000')
  })

  it('handles >32 concurrent distinct themes on a cold worker without disposing in-use themes', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const registry = makeRegistry()

    const results = await Promise.all(
      Array.from({ length: 40 }, async (_, index) => {
        const hex = `#${((index * 17) % 256).toString(16).padStart(2, '0').toUpperCase()}88CC`
        const name = `theme-${index}`
        const provider = createTreeSitterHighlighterProvider({
          workerOwner: owner,
          languageResolver: registry,
          theme: name,
          resolveTheme: async () => customTheme(name, hex),
        })
        const buffer = createEditorTextBuffer(`const v${index} = ${index}\n`)
        const analysis = createEditorDocumentAnalysis({ buffer, documentId: `t${index}.ts` })
        cleanups.push(() => analysis.dispose())
        const session = analysis.borrowHighlighter({ provider, languageId: 'typescript' })!
        cleanups.push(() => session.dispose())
        const result = await session.refresh(buffer.getTextSnapshot())
        return {
          expected: hex,
          actual: result.tokens.toTokens().find((token) => token.start === 0)?.style.color,
        }
      }),
    )

    for (const item of results) {
      expect(item.actual).toBe(item.expected)
    }
  })

  it('isolates token colors between providers sharing a worker with the same theme name', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const registry = makeRegistry()

    const providerA = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: registry,
      theme: 'github-dark',
      resolveTheme: async () => customTheme('github-dark', '#FF1122'),
    })
    const providerB = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: registry,
      theme: 'github-dark',
      resolveTheme: async () => customTheme('github-dark', '#22CCFF'),
    })

    const bufA = createEditorTextBuffer('const a = 1\n')
    const analysisA = createEditorDocumentAnalysis({ buffer: bufA, documentId: 'a.ts' })
    cleanups.push(() => analysisA.dispose())
    const sessionA = analysisA.borrowHighlighter({ provider: providerA, languageId: 'typescript' })!
    cleanups.push(() => sessionA.dispose())
    const resA = await sessionA.refresh(bufA.getTextSnapshot())

    const bufB = createEditorTextBuffer('const b = 2\n')
    const analysisB = createEditorDocumentAnalysis({ buffer: bufB, documentId: 'b.ts' })
    cleanups.push(() => analysisB.dispose())
    const sessionB = analysisB.borrowHighlighter({ provider: providerB, languageId: 'typescript' })!
    cleanups.push(() => sessionB.dispose())
    const resB = await sessionB.refresh(bufB.getTextSnapshot())

    expect(resA.tokens.toTokens().find((token) => token.start === 0)?.style.color).toBe('#FF1122')
    expect(resB.tokens.toTokens().find((token) => token.start === 0)?.style.color).toBe('#22CCFF')
  })

  it('opens unsupported document languages as plain text instead of throwing', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })

    const buffer = createEditorTextBuffer('DISPLAY "hello".\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'lookup.cob' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowHighlighter({ provider, languageId: 'cobol' })!
    cleanups.push(() => session.dispose())

    const result = await session.refresh(buffer.getTextSnapshot())
    expect(result.tokens.toTokens()).toEqual([])
    expect(result.theme?.backgroundColor).toBeDefined()
  })

  it('highlights embedded JavaScript and CSS inside HTML under VS Code themes', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })

    const html = '<style>body { color: red; }</style>\n<script>const x = 42;</script>\n'
    const buffer = createEditorTextBuffer(html)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'page.html' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowHighlighter({ provider, languageId: 'html' })!
    cleanups.push(() => session.dispose())

    const result = await session.refresh(buffer.getTextSnapshot())
    const tokens = result.tokens.toTokens()
    const defaultFg = result.theme?.foregroundColor?.toUpperCase()
    const colorOf = (needle: string) => {
      const start = html.indexOf(needle)
      return tokens
        .find((token) => token.start <= start && token.end >= start + needle.length)
        ?.style.color?.toUpperCase()
    }

    expect(colorOf('const')).toBeDefined()
    expect(colorOf('const')).not.toBe(defaultFg)
    expect(colorOf('42')).toBeDefined()
    expect(colorOf('42')).not.toBe(defaultFg)
    expect(colorOf('color')).toBeDefined()
    expect(colorOf('color')).not.toBe(defaultFg)
  })

  it('masks oversized lines before multi-layer fallback parsing so comments do not bleed', async () => {
    const owner = createTreeSitterWorkerOwner({ maxTokenizationLineLength: () => 25 })
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'custom',
      resolveTheme: async () => ({
        name: 'custom',
        type: 'dark',
        colors: { 'editor.background': '#101010', 'editor.foreground': '#EEEEEE' },
        tokenColors: [
          { scope: ['comment'], settings: { foreground: '#777777' } },
          { scope: ['entity.name.tag'], settings: { foreground: '#22CC66' } },
        ],
      }),
    })

    const svelte = `<!-- ${'x'.repeat(40)}\n<div>ok</div>\n`
    const buffer = createEditorTextBuffer(svelte)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'App.svelte' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowHighlighter({ provider, languageId: 'svelte' })!
    cleanups.push(() => session.dispose())

    const result = await session.refresh(buffer.getTextSnapshot())
    const tokens = result.tokens.toTokens()
    const divIndex = svelte.indexOf('div')
    const divToken = tokens.find((token) => token.start <= divIndex && token.end >= divIndex + 3)
    expect(divToken?.style.color).toBe('#22CC66')
  })

  it('releases the shared default worker owner when a standalone highlighter plugin disposes', async () => {
    await flushDefaultTreeSitterProvider()
    const key = Symbol.for('@singapore-editor/tree-sitter/default-provider')
    const state = globalThis as Record<PropertyKey, unknown>
    expect(state[key]).toBeUndefined()

    const host = document.createElement('div')
    host.style.cssText = 'width: 400px; height: 200px;'
    document.body.append(host)
    cleanups.push(() => host.remove())

    const editor = new Editor(host, {
      plugins: [
        createTreeSitterHighlighterPlugin({
          languageResolver: makeRegistry(),
          theme: 'github-light',
          resolveTheme: async () => ({ ...githubLight, name: 'github-light' }),
        }),
      ],
    })
    editor.setText('const ok = 1\n', { languageId: 'typescript' })
    await vi.waitFor(() => {
      expect(editor.getState().initialHighlightStatus).toBe('painted')
    })
    expect(state[key]).toBeDefined()

    editor.dispose()
    await flushDefaultTreeSitterProvider()
    expect(state[key]).toBeUndefined()
  })

  it('colors Markdown and MDX fenced code blocks on a cold worker without leaking retained reads or markdown docs', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })

    const markdown = '# Heading\n\n```ts\nconst answer = 42\n```\n'
    const mdBuffer = createEditorTextBuffer(markdown)
    const mdAnalysis = createEditorDocumentAnalysis({ buffer: mdBuffer, documentId: 'cold.md' })
    cleanups.push(() => mdAnalysis.dispose())
    const mdSession = mdAnalysis.borrowHighlighter({ provider, languageId: 'markdown' })!
    cleanups.push(() => mdSession.dispose())

    const mdResult = await mdSession.refresh(mdBuffer.getTextSnapshot())
    const mdTokens = mdResult.tokens.toTokens()
    const defaultFg = mdResult.theme?.foregroundColor?.toUpperCase()
    const colorOf = (text: string, tokens: typeof mdTokens, needle: string) => {
      const start = text.indexOf(needle)
      return tokens
        .find((token) => token.start <= start && token.end >= start + needle.length)
        ?.style.color?.toUpperCase()
    }
    expect(colorOf(markdown, mdTokens, 'const')).toBeDefined()
    expect(colorOf(markdown, mdTokens, 'const')).not.toBe(defaultFg)
    expect(colorOf(markdown, mdTokens, '42')).toBeDefined()
    expect(colorOf(markdown, mdTokens, '42')).not.toBe(defaultFg)

    // Repeated HTML and MDX refreshes must not leak source reads or cached Markdown documents.
    const htmlBuffer = createEditorTextBuffer('<script>const x = 1;</script>\n')
    const htmlView = createEditorBufferSession(htmlBuffer)
    const htmlAnalysis = createEditorDocumentAnalysis({
      buffer: htmlBuffer,
      documentId: 'leak.html',
    })
    const htmlSession = htmlAnalysis.borrowHighlighter({ provider, languageId: 'html' })!
    for (let step = 0; step < 4; step += 1) {
      htmlView.applyEdits([{ from: 18, to: 19, text: String(step + 2) }])
      await htmlSession.refresh(htmlBuffer.getTextSnapshot())
    }
    htmlSession.dispose()
    htmlAnalysis.dispose()

    const mdxOwner = createTreeSitterWorkerOwner()
    owners.push(mdxOwner)
    const mdxProvider = createTreeSitterHighlighterProvider({
      workerOwner: mdxOwner,
      languageResolver: makeRegistry(),
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })
    const mdxText = '# Title\n\n```ts\nconst n = 7\n```\n'
    const mdxBuffer = createEditorTextBuffer(mdxText)
    const mdxAnalysis = createEditorDocumentAnalysis({ buffer: mdxBuffer, documentId: 'cold.mdx' })
    const mdxSession = mdxAnalysis.borrowHighlighter({ provider: mdxProvider, languageId: 'mdx' })!
    const mdxResult = await mdxSession.refresh(mdxBuffer.getTextSnapshot())
    const mdxConstColor = colorOf(mdxText, mdxResult.tokens.toTokens(), 'const')
    expect(mdxConstColor).toBeDefined()
    expect(mdxConstColor).not.toBe(defaultFg)
    mdxSession.dispose()
    mdxAnalysis.dispose()
    mdSession.dispose()
    mdAnalysis.dispose()

    await owner.awaitIdleFence()
    await mdxOwner.awaitIdleFence()
    for (const activeOwner of [owner, mdxOwner]) {
      const retention = await activeOwner.inspectRetention()
      expect(retention?.markdownDocumentEntries ?? 0).toBe(0)
      expect(retention?.markdownDocumentCount ?? 0).toBe(0)
      expect(retention?.treeCount ?? 0).toBe(0)
      expect(retention?.source.readCount ?? 0).toBe(0)
      expect(retention?.source.documentCount ?? 0).toBe(0)
    }

    // A broken fence grammar inside Markdown must not leak retained source reads when parsing fails.
    const brokenRegistry = makeRegistry()
    brokenRegistry.registerLanguage(
      {
        id: 'brokenfence',
        wasmUrl: 'data:application/wasm;base64,AAAA',
        highlightQuerySource: '(identifier) @variable',
      },
      { replace: true },
    )
    const brokenOwner = createTreeSitterWorkerOwner()
    owners.push(brokenOwner)
    const brokenProvider = createTreeSitterHighlighterProvider({
      workerOwner: brokenOwner,
      languageResolver: brokenRegistry,
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })
    const brokenBuffer = createEditorTextBuffer('# Broken\n\n```brokenfence\nfoo\n```\n')
    const brokenAnalysis = createEditorDocumentAnalysis({
      buffer: brokenBuffer,
      documentId: 'broken.md',
    })
    cleanups.push(() => brokenAnalysis.dispose())
    const brokenSession = brokenAnalysis.borrowHighlighter({
      provider: brokenProvider,
      languageId: 'markdown',
    })!
    cleanups.push(() => brokenSession.dispose())
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(brokenSession.refresh(brokenBuffer.getTextSnapshot())).rejects.toThrow()
    }
    await brokenOwner.awaitIdleFence()
    const brokenRetention = await brokenOwner.inspectRetention()
    expect(brokenRetention?.source.readCount ?? 0).toBe(0)
  })

  it('resolves language aliases through createTreeSitterSyntaxProvider and handles prototype keys safely', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const syntax = createTreeSitterSyntaxProvider({ workerOwner: owner })
    for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS) {
      syntax.registerLanguage(contribution, { replace: true })
    }
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: syntax,
      theme: 'red',
      resolveTheme: async () => customTheme('red', '#FF0000'),
    })

    const tsBuffer = createEditorTextBuffer('const ok = 1\n')
    const tsAnalysis = createEditorDocumentAnalysis({ buffer: tsBuffer, documentId: 'alias.ts' })
    cleanups.push(() => tsAnalysis.dispose())
    const tsSession = tsAnalysis.borrowHighlighter({ provider, languageId: 'ts' })!
    cleanups.push(() => tsSession.dispose())
    const tsResult = await tsSession.refresh(tsBuffer.getTextSnapshot())
    expect(tsResult.tokens.toTokens().find((token) => token.start === 0)?.style.color).toBe(
      '#FF0000',
    )

    for (const key of ['constructor', '__proto__']) {
      const buf = createEditorTextBuffer('plain text\n')
      const analysis = createEditorDocumentAnalysis({ buffer: buf, documentId: `${key}.txt` })
      cleanups.push(() => analysis.dispose())
      const session = analysis.borrowHighlighter({ provider, languageId: key })!
      cleanups.push(() => session.dispose())
      const result = await session.refresh(buf.getTextSnapshot())
      expect(result.tokens.toTokens()).toEqual([])
    }

    // A registered custom grammar whose id collides with an Object.prototype key must also work.
    const cContribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'c')!
    const protoRegistry = makeRegistry()
    protoRegistry.registerLanguage(
      {
        ...cContribution,
        id: 'constructor',
        aliases: [],
        extensions: [],
        filenames: [],
      },
      { replace: true },
    )
    const protoProvider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: protoRegistry,
      theme: 'red',
      resolveTheme: async () => customTheme('red', '#FF0000'),
    })
    const protoBuffer = createEditorTextBuffer('int main(void) { return 0; }\n')
    const protoAnalysis = createEditorDocumentAnalysis({
      buffer: protoBuffer,
      documentId: 'custom.ctor',
    })
    cleanups.push(() => protoAnalysis.dispose())
    const protoSession = protoAnalysis.borrowHighlighter({
      provider: protoProvider,
      languageId: 'constructor',
    })!
    cleanups.push(() => protoSession.dispose())
    const protoResult = await protoSession.refresh(protoBuffer.getTextSnapshot())
    expect(protoResult.tokens.toTokens().length).toBeGreaterThan(0)
  })

  it('releases the default worker lease when session setup throws synchronously', async () => {
    await flushDefaultTreeSitterProvider()
    const key = Symbol.for('@singapore-editor/tree-sitter/default-provider')
    const state = globalThis as Record<PropertyKey, unknown>
    expect(state[key]).toBeUndefined()

    const provider = createTreeSitterHighlighterProvider({
      languageResolver: makeRegistry(),
      theme: () => {
        throw new Error('theme getter boom')
      },
      resolveTheme: async () => customTheme('red', '#FF0000'),
    })

    const buffer = createEditorTextBuffer('const x = 1\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'boom.ts' })
    cleanups.push(() => analysis.dispose())
    expect(() => analysis.borrowHighlighter({ provider, languageId: 'typescript' })).toThrow(
      'theme getter boom',
    )

    await flushDefaultTreeSitterProvider()
    expect(state[key]).toBeUndefined()
  })

  it('highlights newly added Fregat languages with VS Code themes via Zed-plus fallback', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })

    const cases = [
      { id: 'ruby', file: 'app.rb', text: 'def greet\n  return "hello"\nend\n', token: 'def' },
      { id: 'kotlin', file: 'Main.kt', text: 'fun greet(): String = "hello"\n', token: 'fun' },
      {
        id: 'terraform',
        file: 'main.tf',
        text: 'resource "demo" "x" {\n  name = "hi"\n}\n',
        token: 'resource',
      },
      { id: 'diff', file: 'a.diff', text: '--- a.txt\n+++ a.txt\n-old\n+new\n', token: '+new' },
      {
        id: 'vue',
        file: 'App.vue',
        text: '<template><h1>Hi</h1></template><script lang="ts">const n = 1</script><style>h1 { color: red }</style>\n',
        token: 'const',
      },
      {
        id: 'vue',
        file: 'Unquoted.vue',
        text: '<script setup lang=ts>const n: number = 1</script>\n',
        token: 'const',
      },
      {
        id: 'vue',
        file: 'DataLang.vue',
        text: '<script data-lang="anything">const n = 1</script><style data-lang="anything">h1 { color: red }</style>\n',
        token: 'const',
      },
      {
        id: 'vue',
        file: 'DataLangStyle.vue',
        text: '<style data-lang="anything">h1 { color: red }</style>\n',
        token: 'color',
      },
      {
        id: 'vue',
        file: 'QuotedLangInAttr.vue',
        text: '<script data-note="mention lang=ts here">const n = 1</script>\n',
        token: 'const',
      },
      {
        id: 'vue',
        file: 'QuotedLangInStyleAttr.vue',
        text: '<style data-note="mention lang=scss here">h1 { color: red }</style>\n',
        token: 'color',
      },
      {
        id: 'vue',
        file: 'ValuelessLangScript.vue',
        text: '<script lang>export default {}</script>\n',
        token: 'export',
      },
      {
        id: 'vue',
        file: 'EmptyLangScript.vue',
        text: '<script lang="">export default {}</script>\n',
        token: 'export',
      },
      {
        id: 'vue',
        file: 'ValuelessLangStyle.vue',
        text: '<style lang>h1 { color: red }</style>\n',
        token: 'color',
      },
      {
        id: 'vue',
        file: 'EmptyLangStyle.vue',
        text: '<style lang="">h1 { color: red }</style>\n',
        token: 'color',
      },
      {
        id: 'vue',
        file: 'UpperLangScript.vue',
        text: '<script LANG=ts>export default {}</script>\n',
        token: 'export',
      },
      {
        id: 'vue',
        file: 'UpperLangStyle.vue',
        text: '<style LANG=scss>h1 { color: red }</style>\n',
        token: 'color',
      },
      {
        id: 'jsx',
        file: 'untitled-jsx',
        text: 'const view = <div />\n',
        token: 'div',
      },
      {
        id: 'javascriptreact',
        file: 'untitled-jsreact',
        text: 'const view = <div />\n',
        token: 'div',
      },
      {
        id: 'jsonc',
        file: 'bun.lock',
        text: '{\n  // note\n  "name": "app",\n}\n',
        token: '// note',
      },
      {
        id: 'objective-cpp',
        file: 'a.mm',
        text: 'namespace demo { template <typename T> class Holder {}; }\n@interface Box : NSObject\n@end\n',
        token: 'template',
      },
      {
        id: 'objective-cpp',
        file: 'b.mm',
        text: 'namespace demo { template <typename T> class Holder {}; }\n@interface Box : NSObject\n@end\n',
        token: '@interface',
      },
      {
        id: 'ocaml-interface',
        file: 'demo.mli',
        text: 'val greet : string -> string\n',
        token: 'val',
      },
      {
        id: 'ocaml',
        file: 'inferred.mli',
        text: 'val greet : string -> string\n',
        token: 'val',
      },
      {
        id: 'fsharp-signature',
        file: 'demo.fsi',
        text: 'module Demo\nval greet: name: string -> string\n',
        token: 'val',
      },
      {
        id: 'fsharp',
        file: 'inferred.fsi',
        text: 'module Demo\nval greet: name: string -> string\n',
        token: 'val',
      },
      {
        id: 'fs',
        file: 'alias-fs.fsi',
        text: 'module Demo\nval greet: name: string -> string\n',
        token: 'val',
      },
      {
        id: 'f#',
        file: 'alias-fsharp.fsi',
        text: 'module Demo\nval greet: name: string -> string\n',
        token: 'val',
      },
      { id: 'zig', file: 'main.zig', text: 'pub fn main() void {}\n', token: 'fn' },
      {
        id: 'scss',
        file: 'theme.scss',
        text: '$accent: #3b82f6;\n.card { color: $accent; }\n',
        token: '$accent',
      },
      { id: 'xml', file: 'a.xml', text: '<root attr="1">ok</root>\n', token: 'root' },
      { id: 'dockerfile', file: 'Dockerfile', text: 'FROM node:22\nENV APP="hi"\n', token: 'FROM' },
    ] as const

    for (const sample of cases) {
      const buffer = createEditorTextBuffer(sample.text)
      const analysis = createEditorDocumentAnalysis({ buffer, documentId: sample.file })
      cleanups.push(() => analysis.dispose())
      const session = analysis.borrowHighlighter({ provider, languageId: sample.id })!
      cleanups.push(() => session.dispose())
      const result = await session.refresh(buffer.getTextSnapshot())
      const tokens = result.tokens.toTokens()
      const defaultFg = result.theme?.foregroundColor?.toUpperCase()
      const start = sample.text.indexOf(sample.token)
      const hit = tokens.find(
        (token) => token.start <= start && token.end >= start + sample.token.length,
      )
      expect(hit?.style.color, `${sample.id}:${sample.token}`).toBeDefined()
      expect(hit?.style.color?.toUpperCase(), `${sample.id}:${sample.token}`).not.toBe(defaultFg)
    }

    // When only `ocaml` (and not `ocaml-interface`) is registered, `.mli` must fall back to `ocaml`
    // rather than failing to resolve and returning empty tokens.
    const ocamlOnlyRegistry = createTreeSitterLanguageRegistry()
    ocamlOnlyRegistry.registerLanguage(
      TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'ocaml')!,
    )
    const ocamlOnlyProvider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: ocamlOnlyRegistry,
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })
    const mliBuffer = createEditorTextBuffer('let greet x = x\n')
    const mliAnalysis = createEditorDocumentAnalysis({
      buffer: mliBuffer,
      documentId: 'fallback.mli',
    })
    cleanups.push(() => mliAnalysis.dispose())
    const mliSession = mliAnalysis.borrowHighlighter({
      provider: ocamlOnlyProvider,
      languageId: 'ocaml',
    })!
    cleanups.push(() => mliSession.dispose())
    const mliResult = await mliSession.refresh(mliBuffer.getTextSnapshot())
    expect(mliResult.tokens.toTokens().length).toBeGreaterThan(0)

    // Verify `treeSitterHighlightLanguageForDocument` preserves explicit overrides while applying
    // extension inference to default aliases (with fallback when sibling grammars are unavailable).
    const fullRegistry = makeRegistry()
    expect(
      treeSitterHighlightLanguageForDocument(
        { documentId: 'demo.fsi', languageId: 'fs' },
        undefined,
        fullRegistry,
      ),
    ).toEqual({ languageId: 'fsharp-signature', fallbackLanguageId: 'fsharp' })
    expect(
      treeSitterHighlightLanguageForDocument(
        { documentId: 'demo.fsi', languageId: 'f#' },
        undefined,
        fullRegistry,
      ),
    ).toEqual({ languageId: 'fsharp-signature', fallbackLanguageId: 'fsharp' })
    expect(
      treeSitterHighlightLanguageForDocument(
        { documentId: 'demo.fsi', languageId: 'fs' },
        { fs: 'fsharp' },
        fullRegistry,
      ),
    ).toEqual({ languageId: 'fsharp' })

    // Explicit grammar mapping (`custom -> typescript`) on `sample.tsx` must stay `typescript`
    // even when only `typescript` is registered (no filename override to `tsx`).
    const tsOnlyRegistry = createTreeSitterLanguageRegistry()
    tsOnlyRegistry.registerLanguage(
      TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!,
    )
    const explicitOverrideProvider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: tsOnlyRegistry,
      languages: { custom: 'typescript' },
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })
    const tsxOverrideBuf = createEditorTextBuffer('const answer: number = 42\n')
    const tsxOverrideAnalysis = createEditorDocumentAnalysis({
      buffer: tsxOverrideBuf,
      documentId: 'sample.tsx',
    })
    cleanups.push(() => tsxOverrideAnalysis.dispose())
    const tsxOverrideSession = tsxOverrideAnalysis.borrowHighlighter({
      provider: explicitOverrideProvider,
      languageId: 'custom',
    })!
    cleanups.push(() => tsxOverrideSession.dispose())
    const tsxOverrideResult = await tsxOverrideSession.refresh(tsxOverrideBuf.getTextSnapshot())
    expect(tsxOverrideResult.tokens.toTokens().length).toBeGreaterThan(0)

    // A custom resolver whose `resolveLanguageAlias` returns null for canonical IDs must still load
    // `fsharp-signature` for `sample.fsi` through `resolveTreeSitterLanguage`.
    const fsharpResolvedIds: string[] = []
    const canonicalById = new Map(
      TREE_SITTER_LANGUAGE_CONTRIBUTIONS.map((entry) => [entry.id, entry]),
    )
    const nullCanonicalAliasResolver = {
      resolveLanguageAlias: (alias: string | null | undefined) =>
        alias === 'fs' ? 'fsharp' : null,
      resolveTreeSitterLanguage: async (languageId: string) => {
        fsharpResolvedIds.push(languageId)
        const contribution = canonicalById.get(languageId)
        return contribution ? fullRegistry.resolveTreeSitterLanguage(contribution.id) : null
      },
    }
    const fsiProvider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: nullCanonicalAliasResolver,
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })
    const fsiBuf = createEditorTextBuffer('module Demo\nval greet: name: string -> string\n')
    const fsiAnalysis = createEditorDocumentAnalysis({
      buffer: fsiBuf,
      documentId: 'sample.fsi',
    })
    cleanups.push(() => fsiAnalysis.dispose())
    const fsiSession = fsiAnalysis.borrowHighlighter({
      provider: fsiProvider,
      languageId: 'fsharp',
    })!
    cleanups.push(() => fsiSession.dispose())
    const fsiResult = await fsiSession.refresh(fsiBuf.getTextSnapshot())
    expect(fsiResult.tokens.toTokens().length).toBeGreaterThan(0)
    expect(fsharpResolvedIds).toContain('fsharp-signature')

    // A custom resolver implementing only exact-ID `resolveTreeSitterLanguage` (no `resolveLanguageAlias`)
    // must still highlight default aliases (`js`, `ts`, `node`) without needing them in `languages`.
    const asyncOnlyResolver = {
      resolveTreeSitterLanguage: async (languageId: string) => {
        const contribution = canonicalById.get(languageId)
        return contribution ? fullRegistry.resolveTreeSitterLanguage(contribution.id) : null
      },
    }
    const asyncOnlyProvider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: asyncOnlyResolver,
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })
    for (const alias of ['js', 'node', 'ts'] as const) {
      const buf = createEditorTextBuffer('const answer = 42\n')
      const analysis = createEditorDocumentAnalysis({
        buffer: buf,
        documentId: `untitled-${alias}`,
      })
      cleanups.push(() => analysis.dispose())
      const session = analysis.borrowHighlighter({
        provider: asyncOnlyProvider,
        languageId: alias,
      })!
      cleanups.push(() => session.dispose())
      const result = await session.refresh(buf.getTextSnapshot())
      expect(result.tokens.toTokens().length, alias).toBeGreaterThan(0)
    }

    // Shared worker with only `ocaml` registered (no `languageResolver` on the highlighter):
    // opening `sample.mli` with languageId `ocaml` must fall back to the worker's registered `ocaml`
    // grammar instead of returning only default foreground.
    const sharedOwner = createTreeSitterWorkerOwner()
    owners.push(sharedOwner)
    const syntaxProvider = createTreeSitterSyntaxProvider({ workerOwner: sharedOwner })
    syntaxProvider.registerLanguage(
      TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'ocaml')!,
    )
    const sharedHighlighter = createTreeSitterHighlighterProvider({
      workerOwner: sharedOwner,
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })
    const sharedMliBuf = createEditorTextBuffer('let greet x = x\n')
    const sharedMliAnalysis = createEditorDocumentAnalysis({
      buffer: sharedMliBuf,
      documentId: 'sample.mli',
    })
    cleanups.push(() => sharedMliAnalysis.dispose())
    const sharedStructural = sharedMliAnalysis.borrowStructural({
      provider: syntaxProvider,
      languageId: 'ocaml',
    })!
    cleanups.push(() => sharedStructural.dispose())
    await sharedStructural.refresh(sharedMliBuf.getTextSnapshot())
    const sharedHighlightSession = sharedMliAnalysis.borrowHighlighter({
      provider: sharedHighlighter,
      languageId: 'ocaml',
    })!
    cleanups.push(() => sharedHighlightSession.dispose())
    const sharedHighlightResult = await sharedHighlightSession.refresh(
      sharedMliBuf.getTextSnapshot(),
    )
    const sharedDefaultFg = sharedHighlightResult.theme?.foregroundColor?.toUpperCase()
    const letToken = sharedHighlightResult.tokens
      .toTokens()
      .find((token) => token.start <= 0 && token.end >= 3)
    expect(letToken?.style.color).toBeDefined()
    expect(letToken?.style.color?.toUpperCase()).not.toBe(sharedDefaultFg)
  })

  it('highlights .scss documents and <style lang="scss"> injections under imported VS Code themes', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'github-dark',
      resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
    })

    const scssSource = [
      '// Theme tokens',
      '@use "sass:math" as math;',
      '$color: #3b82f6 !default;',
      '$spacing: 12px;',
      '@mixin pill($pad: 8px) {',
      '  padding: $pad;',
      '}',
      '@for $i from 1 to 3 {',
      '  .col-#{$i} { width: math.div(8px, 2); }',
      '}',
      '@for $i from 1 through 3 {',
      '  .row-#{$i} { margin: $i * 4px; }',
      '}',
      '.card {',
      '  @include pill($spacing);',
      '  color: $color;',
      '  a::before { content: "ready"; }',
      '  &.active {',
      '    border-color: $color;',
      '  }',
      '}',
      '',
    ].join('\n')

    const scssBuffer = createEditorTextBuffer(scssSource)
    const scssAnalysis = createEditorDocumentAnalysis({
      buffer: scssBuffer,
      documentId: 'styles/card.scss',
    })
    cleanups.push(() => scssAnalysis.dispose())
    const scssSession = scssAnalysis.borrowHighlighter({ provider, languageId: 'scss' })!
    cleanups.push(() => scssSession.dispose())

    const scssResult = await scssSession.refresh(scssBuffer.getTextSnapshot())
    const scssTokens = scssResult.tokens.toTokens()
    const defaultFg = scssResult.theme?.foregroundColor?.toUpperCase()

    expect(scssTokens.length).toBeGreaterThan(0)
    const distinctColors = new Set(
      scssTokens
        .map((token) => token.style.color?.toUpperCase())
        .filter((color): color is string => Boolean(color) && color !== defaultFg),
    )
    expect(distinctColors.size).toBeGreaterThan(2)

    const tokenColorAt = (
      text: string,
      tokens: typeof scssTokens,
      needle: string,
      fromIndex = 0,
    ) => {
      const start = text.indexOf(needle, fromIndex)
      expect(start, `needle ${needle}`).toBeGreaterThanOrEqual(0)
      return tokens
        .find((token) => token.start <= start && token.end >= start + needle.length)
        ?.style.color?.toUpperCase()
    }

    for (const needle of [
      '// Theme tokens',
      '@use',
      '$color',
      '@mixin',
      'math',
      'div',
      'padding',
      'color',
      '"ready"',
    ]) {
      const actual = tokenColorAt(scssSource, scssTokens, needle)
      expect(actual, `scss:${needle}`).toBeDefined()
      expect(actual, `scss:${needle}`).not.toBe(defaultFg)
    }

    // Verify a theme targeting VS Code's exact SCSS scopes (`source.css.scss variable.scss`,
    // `entity.other.attribute-name.class.css`, `entity.other.attribute-name.id.css`,
    // `punctuation.access.module.scss`, `support.function.misc.scss`, `entity.name.function.scss`,
    // `keyword.operator.logical.scss`, `comment.line.scss`, and `support.type.property-name.css`)
    // colors selectors, import aliases, variable reassignments, declarations, references, function
    // calls, mixin names, module boundaries, boolean operators, quiet comments, and properties in
    // both standalone `.scss` documents and `<style lang="scss">` injections.
    const exactScopeTheme: VscodeThemeRegistration = {
      name: 'scss-exact-scope',
      type: 'dark',
      colors: { 'editor.background': '#101010', 'editor.foreground': '#EEEEEE' },
      tokenColors: [
        { scope: ['variable.scss'], settings: { foreground: '#FFAA00' } },
        { scope: ['source.css.scss variable.scss'], settings: { foreground: '#FF55AA' } },
        {
          scope: ['source.css.scss variable.interpolation.scss variable.scss'],
          settings: { foreground: '#EE66DD' },
        },
        {
          scope: ['punctuation.definition.interpolation.begin.bracket.curly.scss'],
          settings: { foreground: '#FF8844' },
        },
        {
          scope: ['punctuation.definition.interpolation.end.bracket.curly.scss'],
          settings: { foreground: '#FF8844' },
        },
        { scope: ['entity.other.attribute-name.class.css'], settings: { foreground: '#FF9933' } },
        { scope: ['entity.other.attribute-name.id.css'], settings: { foreground: '#44EEBB' } },
        { scope: ['punctuation.access.module.scss'], settings: { foreground: '#AAFF44' } },
        { scope: ['support.function.misc.scss'], settings: { foreground: '#33DDAA' } },
        { scope: ['variable.parameter.url.scss'], settings: { foreground: '#DDBB44' } },
        { scope: ['string.quoted.double.scss'], settings: { foreground: '#77EE77' } },
        { scope: ['entity.name.function.scss'], settings: { foreground: '#CC88FF' } },
        { scope: ['keyword.operator.logical.scss'], settings: { foreground: '#FF6666' } },
        { scope: ['comment.line.scss'], settings: { foreground: '#8899AA' } },
        { scope: ['support.type.property-name.css'], settings: { foreground: '#55CCFF' } },
      ],
    }
    const exactProvider = createTreeSitterHighlighterProvider({
      workerOwner: owner,
      languageResolver: makeRegistry(),
      theme: 'scss-exact-scope',
      resolveTheme: async () => exactScopeTheme,
    })
    const exactScssText = [
      '@use "theme" as tokens;',
      '@forward "theme" hide $accent;',
      'theme.$accent: red;',
      '$color: #3b82f6;',
      '@mixin pill($pad: 8px) { padding: $pad; }',
      '@if $x and not $y { #hero { opacity: 1; } }',
      '.card-#{$name} {',
      '  --sizes: [sm md];',
      '  --tone: #{$name};',
      '  content: "#{$name}";',
      '  color: red;',
      '}',
      '.card {',
      '  @extend %base !optional;',
      '  @include pill(12px);',
      '  @include theme.reset();',
      '  --icon: sprite.png;',
      '  --namespace: a:b;',
      '  width: math.div(8px, 2);',
      '  background: url(icons/star.svg);',
      '  background-image: uRl(/a.svg);',
      '  --semi-url: url(/assets/icon.svg; );',
      '  --hex-url: url(\\69 con.svg);',
      '  --interp-url: url(#{$asset}/icon.svg);',
      '  content: url(data:image/png;base64,AAAA );',
      '  animation: url-spinner 1s;',
      '  --encoded: url-encode("abc");',
      '  --ns-url: assets.url(icon);',
      '  mask-image: url($path);',
      '  src: url($path + "/font.woff2");',
      '  color: $color// quiet comment',
      '  ;',
      '  border-color: design-tokens.$accent;',
      '}',
      '',
    ].join('\n')
    const exactBuf = createEditorTextBuffer(exactScssText)
    const exactAnalysis = createEditorDocumentAnalysis({
      buffer: exactBuf,
      documentId: 'exact.scss',
    })
    cleanups.push(() => exactAnalysis.dispose())
    const exactSession = exactAnalysis.borrowHighlighter({
      provider: exactProvider,
      languageId: 'scss',
    })!
    cleanups.push(() => exactSession.dispose())
    const exactResult = await exactSession.refresh(exactBuf.getTextSnapshot())
    const exactTokens = exactResult.tokens.toTokens()
    expect(tokenColorAt(exactScssText, exactTokens, 'tokens', 0)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '$accent', 0)).toBe('#FF55AA')
    const reassignIdx = exactScssText.indexOf('theme.$accent:')
    expect(tokenColorAt(exactScssText, exactTokens, 'theme', reassignIdx)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '.', reassignIdx)).toBe('#AAFF44')
    expect(tokenColorAt(exactScssText, exactTokens, '$accent', reassignIdx)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '$color', 0)).toBe('#FF55AA')
    expect(
      tokenColorAt(exactScssText, exactTokens, '$color', exactScssText.indexOf('color: $color')),
    ).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, 'and', exactScssText.indexOf('@if'))).toBe(
      '#FF6666',
    )
    expect(tokenColorAt(exactScssText, exactTokens, 'not', exactScssText.indexOf('@if'))).toBe(
      '#FF6666',
    )
    expect(tokenColorAt(exactScssText, exactTokens, 'hero', exactScssText.indexOf('#hero'))).toBe(
      '#44EEBB',
    )
    const interpCardIdx = exactScssText.indexOf('.card-#{$name}')
    expect(tokenColorAt(exactScssText, exactTokens, 'card-', interpCardIdx)).toBe('#FF9933')
    expect(tokenColorAt(exactScssText, exactTokens, '#{', interpCardIdx)).toBe('#FF8844')
    expect(tokenColorAt(exactScssText, exactTokens, '$name', interpCardIdx)).toBe('#EE66DD')
    expect(tokenColorAt(exactScssText, exactTokens, '}', interpCardIdx)).toBe('#FF8844')
    const toneIdx = exactScssText.indexOf('--tone: #{$name};')
    expect(tokenColorAt(exactScssText, exactTokens, '--tone', toneIdx)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '#{', toneIdx)).toBe('#FF8844')
    expect(tokenColorAt(exactScssText, exactTokens, '$name', toneIdx)).toBe('#EE66DD')
    const contentInterpIdx = exactScssText.indexOf('content: "#{$name}";')
    expect(tokenColorAt(exactScssText, exactTokens, '#{', contentInterpIdx)).toBe('#FF8844')
    expect(tokenColorAt(exactScssText, exactTokens, '$name', contentInterpIdx)).toBe('#EE66DD')
    expect(tokenColorAt(exactScssText, exactTokens, 'color', contentInterpIdx)).toBe('#55CCFF')
    expect(tokenColorAt(exactScssText, exactTokens, 'card', exactScssText.indexOf('.card {'))).toBe(
      '#FF9933',
    )
    expect(tokenColorAt(exactScssText, exactTokens, '// quiet comment', 0)).toBe('#8899AA')
    expect(tokenColorAt(exactScssText, exactTokens, 'pill', exactScssText.indexOf('@mixin'))).toBe(
      '#CC88FF',
    )
    const includeResetIdx = exactScssText.indexOf('theme.reset')
    expect(tokenColorAt(exactScssText, exactTokens, 'theme', includeResetIdx)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '.', includeResetIdx)).toBe('#AAFF44')
    expect(tokenColorAt(exactScssText, exactTokens, 'reset', includeResetIdx)).toBe('#CC88FF')
    const mathIdx = exactScssText.indexOf('math.div')
    expect(tokenColorAt(exactScssText, exactTokens, 'math', mathIdx)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '.', mathIdx)).toBe('#AAFF44')
    expect(tokenColorAt(exactScssText, exactTokens, 'div', mathIdx)).toBe('#33DDAA')
    const literalUrlIdx = exactScssText.indexOf('url(icons/star.svg)')
    expect(tokenColorAt(exactScssText, exactTokens, 'url', literalUrlIdx)).toBe('#33DDAA')
    expect(tokenColorAt(exactScssText, exactTokens, 'icons/star.svg', literalUrlIdx)).toBe(
      '#DDBB44',
    )
    const mixedUrlIdx = exactScssText.indexOf('uRl(/a.svg)')
    expect(tokenColorAt(exactScssText, exactTokens, 'uRl', mixedUrlIdx)).toBe('#33DDAA')
    expect(tokenColorAt(exactScssText, exactTokens, '/a.svg', mixedUrlIdx)).toBe('#DDBB44')
    const semiUrlIdx = exactScssText.indexOf('url(/assets/icon.svg; )')
    expect(tokenColorAt(exactScssText, exactTokens, '/assets/icon.svg;', semiUrlIdx)).toBe(
      '#DDBB44',
    )
    const hexUrlIdx = exactScssText.indexOf('url(\\69 con.svg)')
    expect(tokenColorAt(exactScssText, exactTokens, '\\69 con.svg', hexUrlIdx)).toBe('#DDBB44')
    const interpUrlIdx = exactScssText.indexOf('url(#{$asset}/icon.svg)')
    expect(tokenColorAt(exactScssText, exactTokens, '$asset', interpUrlIdx)).toBe('#EE66DD')
    expect(tokenColorAt(exactScssText, exactTokens, '/icon.svg', interpUrlIdx)).toBe('#DDBB44')
    const dataSpaceIdx = exactScssText.indexOf('url(data:image/png;base64,AAAA )')
    expect(
      tokenColorAt(exactScssText, exactTokens, 'data:image/png;base64,AAAA', dataSpaceIdx),
    ).toBe('#DDBB44')
    expect(tokenColorAt(exactScssText, exactTokens, 'animation', dataSpaceIdx)).toBe('#55CCFF')
    expect(tokenColorAt(exactScssText, exactTokens, 'url-encode', dataSpaceIdx)).toBe('#33DDAA')
    const nsUrlIdx = exactScssText.indexOf('assets.url(icon)')
    expect(tokenColorAt(exactScssText, exactTokens, 'assets', nsUrlIdx)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, 'url', nsUrlIdx)).toBe('#33DDAA')
    expect(tokenColorAt(exactScssText, exactTokens, 'icon', nsUrlIdx)).not.toBe('#DDBB44')
    const varUrlIdx = exactScssText.indexOf('url($path)')
    expect(tokenColorAt(exactScssText, exactTokens, 'url', varUrlIdx)).toBe('#33DDAA')
    expect(tokenColorAt(exactScssText, exactTokens, '$path', varUrlIdx)).toBe('#FF55AA')
    const exprUrlIdx = exactScssText.indexOf('url($path + "/font.woff2")')
    expect(tokenColorAt(exactScssText, exactTokens, '$path', exprUrlIdx)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '"/font.woff2"', exprUrlIdx)).toBe('#77EE77')
    expect(tokenColorAt(exactScssText, exactTokens, '--icon', 0)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '--namespace', 0)).toBe('#FF55AA')
    const modVarIdx = exactScssText.indexOf('design-tokens.$accent')
    expect(tokenColorAt(exactScssText, exactTokens, 'design-tokens', modVarIdx)).toBe('#FF55AA')
    expect(tokenColorAt(exactScssText, exactTokens, '.', modVarIdx)).toBe('#AAFF44')
    expect(tokenColorAt(exactScssText, exactTokens, '$accent', modVarIdx)).toBe('#FF55AA')
    expect(
      tokenColorAt(exactScssText, exactTokens, 'color', exactScssText.indexOf('.card {')),
    ).toBe('#55CCFF')

    // Deleting the closing `)` of a literal `url(...)` must keep following rules highlighted.
    const urlRecoveryInitial =
      '.a{background:url(/a.svg);}.b{color:red;}.c{background:url(/c.svg);}\n'
    const recoveryBuf = createEditorTextBuffer(urlRecoveryInitial)
    const recoveryView = createEditorBufferSession(recoveryBuf)
    const recoveryAnalysis = createEditorDocumentAnalysis({
      buffer: recoveryBuf,
      documentId: 'url-recovery.scss',
    })
    cleanups.push(() => recoveryAnalysis.dispose())
    const recoverySession = recoveryAnalysis.borrowHighlighter({
      provider: exactProvider,
      languageId: 'scss',
    })!
    cleanups.push(() => recoverySession.dispose())
    await recoverySession.refresh(recoveryBuf.getTextSnapshot())
    const firstCloseParen = urlRecoveryInitial.indexOf(')')
    recoveryView.applyEdits([{ from: firstCloseParen, to: firstCloseParen + 1, text: '' }])
    const recoveredSnapshot = recoveryBuf.getTextSnapshot()
    const recoveredText =
      urlRecoveryInitial.slice(0, firstCloseParen) + urlRecoveryInitial.slice(firstCloseParen + 1)
    const recoveredResult = await recoverySession.refresh(recoveredSnapshot)
    const recoveredTokens = recoveredResult.tokens.toTokens()
    const bIdx = recoveredText.indexOf('.b{')
    expect(tokenColorAt(recoveredText, recoveredTokens, 'b', bIdx)).toBe('#FF9933')
    expect(tokenColorAt(recoveredText, recoveredTokens, 'color', bIdx)).toBe('#55CCFF')
    const cIdx = recoveredText.indexOf('.c{')
    expect(tokenColorAt(recoveredText, recoveredTokens, 'c', cIdx)).toBe('#FF9933')
    expect(tokenColorAt(recoveredText, recoveredTokens, 'background', cIdx)).toBe('#55CCFF')
    expect(tokenColorAt(recoveredText, recoveredTokens, 'url', cIdx)).toBe('#33DDAA')
    expect(tokenColorAt(recoveredText, recoveredTokens, '/c.svg', cIdx)).toBe('#DDBB44')

    // Verify <style lang="scss"> injection under VS Code themes for Astro, Svelte, and Vue.
    const embeddedSamples = [
      {
        id: 'astro',
        file: 'Card.astro',
        text: '<style lang="scss">$accent: #3b82f6;\n.card { color: $accent; }</style>\n',
      },
      {
        id: 'svelte',
        file: 'Card.svelte',
        text: '<style lang="scss">$accent: #3b82f6;\n.card { color: $accent; }</style>\n',
      },
      {
        id: 'vue',
        file: 'Card.vue',
        text: '<style lang="scss">$accent: #3b82f6;\n.card { color: $accent; }</style>\n',
      },
    ] as const
    for (const embedded of embeddedSamples) {
      const buf = createEditorTextBuffer(embedded.text)
      const analysis = createEditorDocumentAnalysis({ buffer: buf, documentId: embedded.file })
      cleanups.push(() => analysis.dispose())
      const session = analysis.borrowHighlighter({
        provider: exactProvider,
        languageId: embedded.id,
      })!
      cleanups.push(() => session.dispose())
      const result = await session.refresh(buf.getTextSnapshot())
      const tokens = result.tokens.toTokens()
      expect(tokenColorAt(embedded.text, tokens, '$accent', 0), `${embedded.id}:decl`).toBe(
        '#FF55AA',
      )
      expect(
        tokenColorAt(embedded.text, tokens, '$accent', embedded.text.indexOf('color:')),
        `${embedded.id}:ref`,
      ).toBe('#FF55AA')
      expect(
        tokenColorAt(embedded.text, tokens, 'color', embedded.text.indexOf('.card')),
        `${embedded.id}:prop`,
      ).toBe('#55CCFF')
    }
  })
})
