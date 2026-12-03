import { browserPollTimeout } from '../../../scripts/browser-test-timeouts.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import { createEditorDocumentAnalysis } from '@singapore-editor/core/internals'
import {
  createEditorBufferSession,
  createEditorTextBuffer,
  importVscodeTheme,
  toEditorTokenStore,
  type EditorSyntaxResult,
  type VscodeTheme,
} from '@singapore-editor/core'

import githubDark from '@shikijs/themes/github-dark'
import githubLight from '@shikijs/themes/github-light'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '../../tree-sitter-languages/src/catalog.generated'
import {
  createTreeSitterLanguagePlugin,
  createTreeSitterLanguageRegistry,
  createTreeSitterSyntaxProvider,
  createTreeSitterWorkerOwner,
  resolveTreeSitterSourceLanguage,
  type TreeSitterSyntaxProvider,
  type TreeSitterThemeOptions,
  type TreeSitterWorkerOwner,
} from '../src/index'
import type { TreeSitterWorkerRequest } from '../src/treeSitter/types'

const owners: TreeSitterWorkerOwner[] = []
const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
  await Promise.all(owners.splice(0).map((owner) => owner.dispose()))
})

function makeProvider(
  owner: TreeSitterWorkerOwner,
  theme?: TreeSitterThemeOptions,
  contributions = TREE_SITTER_LANGUAGE_CONTRIBUTIONS,
): TreeSitterSyntaxProvider {
  const provider = createTreeSitterSyntaxProvider({ workerOwner: owner, theme })
  for (const contribution of contributions) {
    provider.registerLanguage(contribution, { replace: true })
  }
  cleanups.push(() => {
    void provider.dispose()
  })
  return provider
}

function makeRegistry() {
  const registry = createTreeSitterLanguageRegistry()
  for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS) {
    registry.registerLanguage(contribution, { replace: true })
  }
  return registry
}

function customTheme(name: string, keywordColor: string, stringColor = '#00AA00'): VscodeTheme {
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

function tokensOf(result: EditorSyntaxResult) {
  return toEditorTokenStore(result.tokens).toTokens()
}

function staticTheme(name: string, theme: VscodeTheme): TreeSitterThemeOptions {
  return {
    current: () => ({ format: 'vscode', theme: name }),
    resolveTheme: async () => theme,
  }
}

describe('Unified Tree-sitter scope-compat VS Code theming', () => {
  it('highlights Wave 1 packs, handles incremental edits, and recolors on theme switch without reparsing', async () => {
    const requestTypes: string[] = []
    const owner = createTreeSitterWorkerOwner({
      workerFactory: () => {
        const worker = new Worker(
          new URL('../src/treeSitter/treeSitter.worker.ts', import.meta.url),
          { type: 'module' },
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
    const themes: Record<string, VscodeTheme> = {
      red: customTheme('red', '#FF0000'),
      blue: customTheme('blue', '#0000FF'),
    }

    const provider = makeProvider(owner, {
      current: () => ({ format: 'vscode', theme: activeTheme }),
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

    const session = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => session.dispose())

    const initial = await session.refresh(buffer.getTextSnapshot())
    const initialTokens = tokensOf(initial)
    expect(initial.theme).toEqual(importVscodeTheme(themes.red!))
    expect(initialTokens.find((t) => t.start === 0)?.style.color).toBe('#FF0000')
    expect(initialTokens.some((t) => t.style.color === '#00AA00')).toBe(true)
    expect(initialTokens.some((t) => t.style.fontStyle === 'italic')).toBe(true)
    expect(requestTypes).toContain('parse')

    // Incremental edit uses edit RPC on the unified Tree-sitter worker
    view.applyEdits([{ from: 0, to: 5, text: 'let' }])
    const edited = await session.refresh(buffer.getTextSnapshot())
    expect(tokensOf(edited).find((t) => t.start === 0)?.style.color).toBe('#FF0000')
    expect(requestTypes).toContain('edit')

    // Theme switch recolors in-place via queryRange with zero additional parse/edit RPCs
    const parsesBefore = requestTypes.filter((t) => t === 'parse' || t === 'edit').length
    const notified = new Promise<void>((resolve) => {
      const unsub = session.onDidChangeTheme(() => {
        unsub()
        resolve()
      })
    })
    activeTheme = 'blue'
    for (const listener of listeners) listener()
    await notified

    const recolored = await session.refresh(buffer.getTextSnapshot())
    expect(recolored.theme).toEqual(importVscodeTheme(themes.blue!))
    expect(tokensOf(recolored).find((t) => t.start === 0)?.style.color).toBe('#0000FF')
    expect(requestTypes).toContain('queryRange')
    expect(requestTypes.filter((t) => t === 'parse' || t === 'edit').length).toBe(parsesBefore)
  })

  it('highlights non-Wave-1 languages via universal Zed-plus capture fallback and Markdown with fences', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = makeProvider(
      owner,
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
    )

    const fixtures = [
      { id: 'main.c', lang: 'c', text: 'int main(void) { return 0; }\n' },
      { id: 'query.sql', lang: 'sql', text: "SELECT id FROM users WHERE name = 'ada';\n" },
      { id: 'doc.md', lang: 'markdown', text: '# Heading\n\n```ts\nconst x = 42\n```\n' },
    ] as const

    for (const fixture of fixtures) {
      const buffer = createEditorTextBuffer(fixture.text)
      const analysis = createEditorDocumentAnalysis({ buffer, documentId: fixture.id })
      cleanups.push(() => analysis.dispose())
      const session = analysis.borrowStructural({
        provider,
        languageId: fixture.lang,
        includeHighlights: true,
        syntaxMode: 'full',
      })!
      cleanups.push(() => session.dispose())
      const result = await session.refresh(buffer.getTextSnapshot())
      const tokens = tokensOf(result)
      expect(tokens.length, `${fixture.lang} should emit VS Code styled tokens`).toBeGreaterThan(0)
      const uniqueColors = new Set(tokens.map((token) => token.style.color).filter(Boolean))
      expect(
        uniqueColors.size,
        `${fixture.lang} should distinguish multiple theme colors`,
      ).toBeGreaterThan(1)
    }
  })

  it('works on the plain Editor simple path without a document session', async () => {
    const host = document.createElement('div')
    host.style.cssText = 'width: 600px; height: 240px;'
    document.body.append(host)
    cleanups.push(() => host.remove())

    const tsLanguage = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find(
      (entry) => entry.id === 'typescript',
    )!
    const editor = new Editor(host, {
      plugins: [
        createTreeSitterLanguagePlugin([tsLanguage], {
          theme: staticTheme('github-light', { ...githubLight, name: 'github-light' }),
        }),
      ],
    })
    cleanups.push(() => editor.dispose())

    editor.setText('export const answer = 42\n', { languageId: 'typescript' })
    await vi.waitFor(
      () => {
        expect(editor.getState().initialHighlightStatus).toBe('painted')
        const view = host.querySelector<HTMLElement>('[data-editor-theme-type="light"]')
        const palette = importVscodeTheme(githubLight)
        expect(view?.style.getPropertyValue('--editor-background')).toBe(palette.backgroundColor)
        expect(view?.style.getPropertyValue('--editor-foreground')).toBe(palette.foregroundColor)
      },
      { timeout: browserPollTimeout },
    )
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
          if (message.payload.type === 'edit' && onFirstEditPosted) {
            const fire = onFirstEditPosted
            onFirstEditPosted = null
            fire()
          }
        })
        return worker
      },
    })
    owners.push(owner)
    const provider = makeProvider(owner, staticTheme('red', customTheme('red', '#FF0000')))

    const buffer = createEditorTextBuffer('const answer = 42\n')
    const view = createEditorBufferSession(buffer)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'abort.ts' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => session.dispose())

    await session.refresh(buffer.getTextSnapshot())

    // Apply `const` -> `let` (-2 chars) and supersede right after `edit` posts so the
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
    const freshSession = freshAnalysis.borrowStructural({
      provider,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => freshSession.dispose())
    const fresh = await freshSession.refresh(freshBuffer.getTextSnapshot())

    expect(tokensOf(afterAbort)).toEqual(tokensOf(fresh))
  })

  it('keeps open packs alive when unrelated grammars register on the same worker', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = makeProvider(owner, staticTheme('red', customTheme('red', '#FF0000')))

    const ts1Buffer = createEditorTextBuffer('const first = 1\n')
    const ts1View = createEditorBufferSession(ts1Buffer)
    const ts1Analysis = createEditorDocumentAnalysis({ buffer: ts1Buffer, documentId: 'one.ts' })
    cleanups.push(() => ts1Analysis.dispose())
    const ts1Session = ts1Analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => ts1Session.dispose())
    await ts1Session.refresh(ts1Buffer.getTextSnapshot())

    // Highlight an unrelated grammar (C), which registers a new language on the worker.
    const cBuffer = createEditorTextBuffer('int main(void) { return 0; }\n')
    const cAnalysis = createEditorDocumentAnalysis({ buffer: cBuffer, documentId: 'main.c' })
    cleanups.push(() => cAnalysis.dispose())
    const cSession = cAnalysis.borrowStructural({
      provider,
      languageId: 'c',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => cSession.dispose())
    await cSession.refresh(cBuffer.getTextSnapshot())

    // Open a second TS document, then incrementally edit the first TS document.
    const ts2Buffer = createEditorTextBuffer('const second = 2\n')
    const ts2Analysis = createEditorDocumentAnalysis({ buffer: ts2Buffer, documentId: 'two.ts' })
    cleanups.push(() => ts2Analysis.dispose())
    const ts2Session = ts2Analysis.borrowStructural({
      provider,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => ts2Session.dispose())
    await ts2Session.refresh(ts2Buffer.getTextSnapshot())

    ts1View.applyEdits([{ from: 0, to: 5, text: 'let' }])
    const edited = await ts1Session.refresh(ts1Buffer.getTextSnapshot())
    expect(tokensOf(edited).find((token) => token.start === 0)?.style.color).toBe('#FF0000')
  })

  it('handles >32 concurrent distinct themes on a cold worker without disposing in-use themes', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const base = makeProvider(owner)

    const results = await Promise.all(
      Array.from({ length: 40 }, async (_, index) => {
        const hex = `#${((index * 17) % 256).toString(16).padStart(2, '0').toUpperCase()}88CC`
        const name = `theme-${index}`
        const provider = base.withTheme(staticTheme(name, customTheme(name, hex)))
        cleanups.push(() => {
          void provider.dispose()
        })
        const buffer = createEditorTextBuffer(`const v${index} = ${index}\n`)
        const analysis = createEditorDocumentAnalysis({ buffer, documentId: `t${index}.ts` })
        cleanups.push(() => analysis.dispose())
        const session = analysis.borrowStructural({
          provider,
          languageId: 'typescript',
          includeHighlights: true,
          syntaxMode: 'full',
        })!
        cleanups.push(() => session.dispose())
        const result = await session.refresh(buffer.getTextSnapshot())
        return {
          expected: hex,
          actual: tokensOf(result).find((token) => token.start === 0)?.style.color,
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

    const providerA = makeProvider(
      owner,
      staticTheme('github-dark', customTheme('github-dark', '#FF1122')),
    )
    const providerB = makeProvider(
      owner,
      staticTheme('github-dark', customTheme('github-dark', '#22CCFF')),
    )

    const bufA = createEditorTextBuffer('const a = 1\n')
    const analysisA = createEditorDocumentAnalysis({ buffer: bufA, documentId: 'a.ts' })
    cleanups.push(() => analysisA.dispose())
    const sessionA = analysisA.borrowStructural({
      provider: providerA,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => sessionA.dispose())
    const resA = await sessionA.refresh(bufA.getTextSnapshot())

    const bufB = createEditorTextBuffer('const b = 2\n')
    const analysisB = createEditorDocumentAnalysis({ buffer: bufB, documentId: 'b.ts' })
    cleanups.push(() => analysisB.dispose())
    const sessionB = analysisB.borrowStructural({
      provider: providerB,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => sessionB.dispose())
    const resB = await sessionB.refresh(bufB.getTextSnapshot())

    expect(tokensOf(resA).find((token) => token.start === 0)?.style.color).toBe('#FF1122')
    expect(tokensOf(resB).find((token) => token.start === 0)?.style.color).toBe('#22CCFF')
  })

  it('opens unsupported document languages as plain text with theme chrome instead of throwing', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = makeProvider(
      owner,
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
    )

    const buffer = createEditorTextBuffer('DISPLAY "hello".\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'lookup.cob' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowStructural({
      provider,
      languageId: 'cobol',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => session.dispose())

    const result = await session.refresh(buffer.getTextSnapshot())
    expect(tokensOf(result)).toEqual([])
    expect(result.theme?.backgroundColor).toBeDefined()
  })

  it('highlights embedded JavaScript and CSS inside HTML under VS Code themes', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = makeProvider(
      owner,
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
    )

    const html = '<style>body { color: red; }</style>\n<script>const x = 42;</script>\n'
    const buffer = createEditorTextBuffer(html)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'page.html' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowStructural({
      provider,
      languageId: 'html',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => session.dispose())

    const result = await session.refresh(buffer.getTextSnapshot())
    const tokens = tokensOf(result)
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

  it('masks oversized lines viewport-locally on top of the real parse and keeps following lines styled', async () => {
    const owner = createTreeSitterWorkerOwner({ maxTokenizationLineLength: () => 25 })
    owners.push(owner)
    const provider = makeProvider(
      owner,
      staticTheme('custom', {
        name: 'custom',
        type: 'dark',
        colors: { 'editor.background': '#101010', 'editor.foreground': '#EEEEEE' },
        tokenColors: [
          { scope: ['comment'], settings: { foreground: '#777777' } },
          { scope: ['entity.name.tag'], settings: { foreground: '#22CC66' } },
        ],
      }),
    )

    const svelte = `<!-- ${'x'.repeat(40)} -->\n<div>ok</div>\n`
    const buffer = createEditorTextBuffer(svelte)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'App.svelte' })
    cleanups.push(() => analysis.dispose())
    const session = analysis.borrowStructural({
      provider,
      languageId: 'svelte',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => session.dispose())

    const result = await session.refresh(buffer.getTextSnapshot())
    const tokens = tokensOf(result)
    const firstLineEnd = svelte.indexOf('\n')
    expect(
      tokens.find((token) => token.start === 0 && token.end === firstLineEnd)?.style.color,
    ).toBe('#EEEEEE')
    expect(owner.inspect().untokenizedLines).toBe(1)
    const divIndex = svelte.indexOf('div')
    const divToken = tokens.find((token) => token.start <= divIndex && token.end >= divIndex + 3)
    expect(divToken?.style.color).toBe('#22CC66')
  })

  it('terminates the view-owned worker when a standalone themed language plugin disposes', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate')
    cleanups.push(() => terminate.mockRestore())

    const host = document.createElement('div')
    host.style.cssText = 'width: 400px; height: 200px;'
    document.body.append(host)
    cleanups.push(() => host.remove())

    const tsLanguage = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find(
      (entry) => entry.id === 'typescript',
    )!
    const editor = new Editor(host, {
      plugins: [
        createTreeSitterLanguagePlugin([tsLanguage], {
          theme: staticTheme('github-light', { ...githubLight, name: 'github-light' }),
        }),
      ],
    })
    cleanups.push(() => editor.dispose())
    editor.setText('const ok = 1\n', { languageId: 'typescript' })
    await expect
      .poll(() => editor.getState().initialHighlightStatus, { timeout: browserPollTimeout })
      .toBe('painted')
    expect(terminate).not.toHaveBeenCalled()

    editor.dispose()
    await vi.waitFor(() => expect(terminate).toHaveBeenCalledOnce(), {
      timeout: browserPollTimeout,
    })
  })

  it('colors Markdown and MDX fenced code blocks on a cold worker without leaking retained reads or markdown docs', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = makeProvider(
      owner,
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
    )

    const markdown = '# Heading\n\n```ts\nconst answer = 42\n```\n'
    const mdBuffer = createEditorTextBuffer(markdown)
    const mdAnalysis = createEditorDocumentAnalysis({ buffer: mdBuffer, documentId: 'cold.md' })
    cleanups.push(() => mdAnalysis.dispose())
    const mdSession = mdAnalysis.borrowStructural({
      provider,
      languageId: 'markdown',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => mdSession.dispose())

    const mdResult = await mdSession.refresh(mdBuffer.getTextSnapshot())
    const mdTokens = tokensOf(mdResult)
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
    const htmlSession = htmlAnalysis.borrowStructural({
      provider,
      languageId: 'html',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    for (let step = 0; step < 4; step += 1) {
      htmlView.applyEdits([{ from: 18, to: 19, text: String(step + 2) }])
      await htmlSession.refresh(htmlBuffer.getTextSnapshot())
    }
    htmlSession.dispose()
    htmlAnalysis.dispose()

    const mdxOwner = createTreeSitterWorkerOwner()
    owners.push(mdxOwner)
    const mdxProvider = makeProvider(
      mdxOwner,
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
    )
    const mdxText = '# Title\n\n```ts\nconst n = 7\n```\n'
    const mdxBuffer = createEditorTextBuffer(mdxText)
    const mdxAnalysis = createEditorDocumentAnalysis({ buffer: mdxBuffer, documentId: 'cold.mdx' })
    const mdxSession = mdxAnalysis.borrowStructural({
      provider: mdxProvider,
      languageId: 'mdx',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    const mdxResult = await mdxSession.refresh(mdxBuffer.getTextSnapshot())
    const mdxConstColor = colorOf(mdxText, tokensOf(mdxResult), 'const')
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
      expect(retention?.documentCount ?? 0).toBe(0)
      expect(retention?.markdownDocumentEntries ?? 0).toBe(0)
      expect(retention?.markdownDocumentCount ?? 0).toBe(0)
      expect(retention?.treeCount ?? 0).toBe(0)
      expect(retention?.source.readCount ?? 0).toBe(0)
      expect(retention?.source.documentCount ?? 0).toBe(0)
    }

    // A broken fence grammar inside Markdown must not leak retained source reads when parsing fails.
    const brokenOwner = createTreeSitterWorkerOwner()
    owners.push(brokenOwner)
    const brokenProvider = makeProvider(
      brokenOwner,
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
    )
    brokenProvider.registerLanguage(
      {
        id: 'brokenfence',
        wasmUrl: 'data:application/wasm;base64,AAAA',
        highlightQuerySource: '(identifier) @variable',
      },
      { replace: true },
    )
    const brokenBuffer = createEditorTextBuffer('# Broken\n\n```brokenfence\nfoo\n```\n')
    const brokenAnalysis = createEditorDocumentAnalysis({
      buffer: brokenBuffer,
      documentId: 'broken.md',
    })
    cleanups.push(() => brokenAnalysis.dispose())
    const brokenSession = brokenAnalysis.borrowStructural({
      provider: brokenProvider,
      languageId: 'markdown',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => brokenSession.dispose())
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(brokenSession.refresh(brokenBuffer.getTextSnapshot())).rejects.toThrow()
    }
    await brokenOwner.awaitIdleFence()
    const liveBrokenRetention = await brokenOwner.inspectRetention()
    // Repeated failed injection retries retain at most the single active Markdown snapshot (zero leaks).
    expect(liveBrokenRetention?.source.readCount ?? 0).toBeLessThanOrEqual(1)
    brokenSession.dispose()
    brokenAnalysis.dispose()
    await brokenOwner.awaitIdleFence()
    const brokenRetention = await brokenOwner.inspectRetention()
    expect(brokenRetention?.source.readCount ?? 0).toBe(0)
  })

  it('resolves language aliases and handles prototype keys safely', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = makeProvider(owner, staticTheme('red', customTheme('red', '#FF0000')))

    const tsBuffer = createEditorTextBuffer('const ok = 1\n')
    const tsAnalysis = createEditorDocumentAnalysis({ buffer: tsBuffer, documentId: 'alias.ts' })
    cleanups.push(() => tsAnalysis.dispose())
    const tsSession = tsAnalysis.borrowStructural({
      provider,
      languageId: 'ts',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => tsSession.dispose())
    const tsResult = await tsSession.refresh(tsBuffer.getTextSnapshot())
    expect(tokensOf(tsResult).find((token) => token.start === 0)?.style.color).toBe('#FF0000')

    for (const key of ['constructor', '__proto__']) {
      const buf = createEditorTextBuffer('plain text\n')
      const analysis = createEditorDocumentAnalysis({ buffer: buf, documentId: `${key}.txt` })
      cleanups.push(() => analysis.dispose())
      const session = analysis.borrowStructural({
        provider,
        languageId: key,
        includeHighlights: true,
        syntaxMode: 'full',
      })!
      cleanups.push(() => session.dispose())
      const result = await session.refresh(buf.getTextSnapshot())
      expect(tokensOf(result)).toEqual([])
    }

    // A registered custom grammar whose id collides with an Object.prototype key must also work.
    const cContribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'c')!
    const protoProvider = makeProvider(owner, staticTheme('red', customTheme('red', '#FF0000')))
    protoProvider.registerLanguage(
      {
        ...cContribution,
        id: 'constructor',
        aliases: [],
        extensions: [],
        filenames: [],
      },
      { replace: true },
    )
    const protoBuffer = createEditorTextBuffer('int main(void) { return 0; }\n')
    const protoAnalysis = createEditorDocumentAnalysis({
      buffer: protoBuffer,
      documentId: 'custom.ctor',
    })
    cleanups.push(() => protoAnalysis.dispose())
    const protoSession = protoAnalysis.borrowStructural({
      provider: protoProvider,
      languageId: 'constructor',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => protoSession.dispose())
    const protoResult = await protoSession.refresh(protoBuffer.getTextSnapshot())
    expect(tokensOf(protoResult).length).toBeGreaterThan(0)
  })

  it('releases the worker lease when session setup throws synchronously', async () => {
    const syntaxProvider = createTreeSitterSyntaxProvider({
      idleTimeoutMs: 0,
      theme: {
        current: () => {
          throw new Error('theme getter boom')
        },
        resolveTheme: async () => customTheme('red', '#FF0000'),
      },
    })
    const tsLanguage = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find(
      (entry) => entry.id === 'typescript',
    )!
    syntaxProvider.registerLanguage(tsLanguage)
    const buffer = createEditorTextBuffer('const x = 1\n')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'boom.ts' })
    try {
      expect(() =>
        analysis.borrowStructural({
          provider: syntaxProvider,
          languageId: 'typescript',
          includeHighlights: true,
          syntaxMode: 'full',
        }),
      ).toThrow('theme getter boom')
    } finally {
      analysis.dispose()
      await syntaxProvider.dispose()
    }
  })

  it('highlights newly added Fregat languages with VS Code themes via Zed-plus fallback', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)
    const provider = makeProvider(
      owner,
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
    )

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
      { id: 'xml', file: 'a.xml', text: '<root attr="1">ok</root>\n', token: 'root' },
      { id: 'dockerfile', file: 'Dockerfile', text: 'FROM node:22\nENV APP="hi"\n', token: 'FROM' },
    ] as const

    for (const sample of cases) {
      const buffer = createEditorTextBuffer(sample.text)
      const analysis = createEditorDocumentAnalysis({ buffer, documentId: sample.file })
      cleanups.push(() => analysis.dispose())
      const session = analysis.borrowStructural({
        provider,
        languageId: sample.id,
        includeHighlights: true,
        syntaxMode: 'full',
      })!
      cleanups.push(() => session.dispose())
      const result = await session.refresh(buffer.getTextSnapshot())
      const tokens = tokensOf(result)
      const defaultFg = result.theme?.foregroundColor?.toUpperCase()
      const start = sample.text.indexOf(sample.token)
      const hit = tokens.find(
        (token) => token.start <= start && token.end >= start + sample.token.length,
      )
      expect(hit?.style.color, `${sample.id}:${sample.token}`).toBeDefined()
      expect(hit?.style.color?.toUpperCase(), `${sample.id}:${sample.token}`).not.toBe(defaultFg)
    }

    // When only `ocaml` (and not `ocaml-interface`) is registered, `.mli` must fall back to `ocaml`.
    const ocamlOnly = makeProvider(
      owner,
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
      [TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'ocaml')!],
    )
    const mliBuffer = createEditorTextBuffer('let greet x = x\n')
    const mliAnalysis = createEditorDocumentAnalysis({
      buffer: mliBuffer,
      documentId: 'fallback.mli',
    })
    cleanups.push(() => mliAnalysis.dispose())
    const mliSession = mliAnalysis.borrowStructural({
      provider: ocamlOnly,
      languageId: 'ocaml',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => mliSession.dispose())
    const mliResult = await mliSession.refresh(mliBuffer.getTextSnapshot())
    expect(tokensOf(mliResult).length).toBeGreaterThan(0)

    // Verify `resolveTreeSitterSourceLanguage` preserves explicit overrides while applying
    // extension inference to default aliases (with fallback when sibling grammars are unavailable).
    const fullRegistry = makeRegistry()
    expect(
      resolveTreeSitterSourceLanguage(
        { documentId: 'demo.fsi', languageId: 'fs' },
        undefined,
        fullRegistry,
      ),
    ).toEqual({ languageId: 'fsharp-signature', fallbackLanguageId: 'fsharp' })
    expect(
      resolveTreeSitterSourceLanguage(
        { documentId: 'demo.fsi', languageId: 'f#' },
        undefined,
        fullRegistry,
      ),
    ).toEqual({ languageId: 'fsharp-signature', fallbackLanguageId: 'fsharp' })
    expect(
      resolveTreeSitterSourceLanguage(
        { documentId: 'demo.fsi', languageId: 'fs' },
        { fs: 'fsharp' },
        fullRegistry,
      ),
    ).toEqual({ languageId: 'fsharp' })
  })

  it('keeps built-in palette free of scope-compat and reports unified document retention accurately', async () => {
    const owner = createTreeSitterWorkerOwner()
    owners.push(owner)

    // A structural-only (editor palette) parse starts the worker without loading scope-compat.
    const syntax = makeProvider(owner, undefined, [
      TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === 'typescript')!,
    ])
    const structuralBuffer = createEditorTextBuffer('const structural = 1\n')
    const structuralAnalysis = createEditorDocumentAnalysis({
      buffer: structuralBuffer,
      documentId: 'structural-only.ts',
    })
    cleanups.push(() => structuralAnalysis.dispose())
    const structuralSession = structuralAnalysis.borrowStructural({
      provider: syntax,
      languageId: 'typescript',
    })!
    cleanups.push(() => structuralSession.dispose())
    await structuralSession.refresh(structuralBuffer.getTextSnapshot())
    expect((await owner.inspectRetention())?.highlight).toEqual({
      packCount: 0,
      themeCount: 0,
    })

    const themed = syntax.withTheme(
      staticTheme('github-dark', { ...githubDark, name: 'github-dark' }),
    )
    cleanups.push(() => {
      void themed.dispose()
    })

    const firstBuffer = createEditorTextBuffer('export const alpha = 1\n')
    const firstAnalysis = createEditorDocumentAnalysis({
      buffer: firstBuffer,
      documentId: 'live-one.ts',
    })
    cleanups.push(() => firstAnalysis.dispose())
    const firstSession = firstAnalysis.borrowStructural({
      provider: themed,
      languageId: 'typescript',
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    cleanups.push(() => firstSession.dispose())
    const firstResult = await firstSession.refresh(firstBuffer.getTextSnapshot())
    expect(tokensOf(firstResult).length).toBeGreaterThan(0)

    const twoLive = await owner.inspectRetention()
    expect(twoLive?.documentCount).toBe(2)
    expect(twoLive?.snapshotCount).toBe(2)
    expect(twoLive?.treeCount).toBe(2)
    expect(twoLive?.highlight.packCount).toBeGreaterThanOrEqual(1)
    expect(twoLive?.highlight.themeCount).toBeGreaterThanOrEqual(1)

    firstSession.dispose()
    firstAnalysis.dispose()
    structuralSession.dispose()
    structuralAnalysis.dispose()
    await owner.awaitIdleFence()

    const released = await owner.inspectRetention()
    expect(released?.documentCount).toBe(0)
    expect(released?.snapshotCount).toBe(0)
    expect(released?.treeCount).toBe(0)
    expect(released?.source.documentCount).toBe(0)
    expect(released?.source.readCount).toBe(0)
  })
})
