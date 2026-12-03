import { browserPollTimeout } from '../../../scripts/browser-test-timeouts.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor, EDITOR_SNIPPET_TOKENS_FEATURE } from '@singapore-editor/dom'
import type { VscodeTheme } from '@singapore-editor/core'
import { createTextDiff } from '@singapore-editor/diff'
import { createDiffEditorOptions, createDiffPlugin } from '@singapore-editor/diff/editor'
import { createTreeSitterLanguagePlugin } from '@singapore-editor/tree-sitter'
import { TSX_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/tsx'
import {
  createHighlightingPlugin,
  createHighlightingService,
  type HighlightingService,
  type HighlightingThemeSelection,
  type HighlightingThemeSource,
} from '../src/index'
import { loanDiffSyntax } from './support/diffLoan'

const services: HighlightingService[] = []
const cleanups: (() => void)[] = []

function service(options?: Parameters<typeof createHighlightingService>[0]) {
  const created = createHighlightingService(options)
  services.push(created)
  return created
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
  await Promise.all(services.splice(0).map((created) => created.dispose()))
})

function keywordTheme(
  name: string,
  keywordColor: string,
  background = '#121212',
  foreground = '#e8e8e8',
): VscodeTheme {
  return {
    name,
    type: 'dark',
    colors: { 'editor.background': background, 'editor.foreground': foreground },
    tokenColors: [
      { scope: ['keyword', 'storage'], settings: { foreground: keywordColor } },
      { scope: ['string'], settings: { foreground: '#55cc77' } },
    ],
  }
}

function mountHost(width = 600, height = 240): HTMLElement {
  const host = document.createElement('div')
  host.style.cssText = `width:${width}px;height:${height}px;position:relative;`
  document.body.append(host)
  cleanups.push(() => host.remove())
  return host
}

describe('Unified highlighting service conformance (§6.5 & §6.7)', () => {
  it('switches prepared diff from stalled theme A to theme B without blocking on A, preserves BOM/CRLF remapping, and toggles Editor <-> VS Code on one session', async () => {
    const stalledA = Promise.withResolvers<VscodeTheme>()
    const aStarted = Promise.withResolvers<void>()
    let selection: HighlightingThemeSelection = { format: 'vscode', id: 'stalled-a' }
    const listeners = new Set<() => void>()
    const source: HighlightingThemeSource = {
      current: () => selection,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    const notify = () => {
      for (const listener of listeners) listener()
    }

    const highlighting = service({
      resolveTheme: async (id) => {
        if (id === 'stalled-a') {
          aStarted.resolve()
          return stalledA.promise
        }
        if (id === 'theme-b') return keywordTheme('theme-b', '#2288ff')
        return keywordTheme('theme-c', '#ee44aa')
      },
    })

    // Include BOM + CRLF so submittedTokens remapping is exercised on both initial color and recolor!
    const oldText = '\uFEFFconst before = 1;\r\nconst same = 2;\r\n'
    const newText = '\uFEFFconst after = 3;\r\nconst same = 2;\r\n'
    const file = createTextDiff({
      oldFile: { path: 'bom.ts', languageId: 'typescript', text: oldText },
      newFile: { path: 'bom.ts', languageId: 'typescript', text: newText },
    })

    const backend = highlighting.documentBackend(source)
    const plugin = createDiffPlugin({
      source: { kind: 'patch', file },
      syntaxBackend: backend,
      borrowPreparedSyntax: highlighting.borrowDiffSyntax(source),
    })
    const host = mountHost()
    const editor = new Editor(host, { ...createDiffEditorOptions(), plugins: [plugin] })
    cleanups.push(() => editor.dispose())

    // Wait until theme A resolution has started and is stalled indefinitely.
    await aStarted.promise

    // Switch to theme B while theme A remains stalled forever -> diff finishes cleanly with theme B!
    selection = { format: 'vscode', id: 'theme-b' }
    notify()

    await vi.waitFor(
      () => {
        const modified = plugin.getPaneProjection('modified')
        expect(modified?.syntaxReady).toBe(true)
        const rendered = editor.getTextSnapshot().materializeFullText()
        const constStart = rendered.indexOf('const after')
        expect(constStart).toBeGreaterThanOrEqual(0)
        const constToken = modified?.tokens.find(
          (token) => token.start === constStart && token.end === constStart + 5,
        )
        expect(constToken?.style.color?.toLowerCase()).toBe('#2288ff')
      },
      { timeout: browserPollTimeout },
    )

    // Switch to theme C: BOM/CRLF offsets remain exact after recolor.
    selection = { format: 'vscode', id: 'theme-c' }
    notify()
    await vi.waitFor(
      () => {
        const modified = plugin.getPaneProjection('modified')
        const rendered = editor.getTextSnapshot().materializeFullText()
        const secondConst = rendered.indexOf('const same')
        expect(secondConst).toBeGreaterThan(0)
        const token = modified?.tokens.find(
          (item) => item.start === secondConst && item.end === secondConst + 5,
        )
        expect(token?.style.color?.toLowerCase()).toBe('#ee44aa')
      },
      { timeout: browserPollTimeout },
    )

    // Toggle to Editor palette and back to VS Code keeping the exact same documentBackend identity.
    expect(highlighting.documentBackend(source)).toBe(backend)
    selection = { format: 'editor' }
    notify()
    await vi.waitFor(
      () => {
        const modified = plugin.getPaneProjection('modified')
        expect(modified?.tokens.some((t) => t.style.color?.includes('var(--editor-syntax-'))).toBe(
          true,
        )
      },
      { timeout: browserPollTimeout },
    )
    expect(highlighting.documentBackend(source)).toBe(backend)

    // Keep stalledA unsettled through disposal to verify clean teardown without hanging!
    editor.dispose()
    await highlighting.dispose()
  })

  it('commits landing-pane wrapper CSS, editor chrome, and tokens atomically on delayed theme switch', async () => {
    const gateB = Promise.withResolvers<VscodeTheme>()
    const gateC = Promise.withResolvers<VscodeTheme>()
    let activeId = 'theme-a'
    const listeners = new Set<() => void>()
    const themes: Record<string, VscodeTheme> = {
      'theme-a': keywordTheme('theme-a', '#ff2222', '#111111', '#eeeeee'),
      'theme-b': keywordTheme('theme-b', '#22ff22', '#112211', '#eeffee'),
      'theme-c': keywordTheme('theme-c', '#2266ff', '#111133', '#eeeeff'),
    }

    const pane = mountHost()
    const committed: { themeId: string | null; bg: string | undefined }[] = []

    const editor = new Editor(pane, {
      onDidCommitTheme: ({ theme, themeId }) => {
        committed.push({ themeId, bg: theme?.backgroundColor })
        pane.dataset.workbenchTheme = themeId ?? 'none'
        pane.style.setProperty('--wb-code-bg', theme?.backgroundColor ?? '')
      },
      plugins: [
        createTreeSitterLanguagePlugin([TSX_TREE_SITTER_LANGUAGE], {
          theme: {
            current: () => ({ format: 'vscode', theme: activeId }),
            resolveTheme: async (id) => {
              if (id === 'theme-b') return gateB.promise
              if (id === 'theme-c') return gateC.promise
              return themes[id]!
            },
            onThemeChanged: (listener) => {
              listeners.add(listener)
              return () => listeners.delete(listener)
            },
          },
        }),
      ],
    })
    cleanups.push(() => editor.dispose())
    editor.setText('export const demo = 1\n', { languageId: 'tsx' })

    await vi.waitFor(
      () => {
        expect(editor.getState().initialHighlightStatus).toBe('painted')
        expect(pane.dataset.workbenchTheme).toBe('theme-a')
        expect(pane.style.getPropertyValue('--wb-code-bg')).toBe('#111111')
      },
      { timeout: browserPollTimeout },
    )

    // Rapid A -> B -> C switch where B and C are delayed: wrapper MUST stay on theme-a until C commits!
    activeId = 'theme-b'
    for (const listener of listeners) listener()
    activeId = 'theme-c'
    for (const listener of listeners) listener()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(pane.dataset.workbenchTheme).toBe('theme-a')
    expect(pane.style.getPropertyValue('--wb-code-bg')).toBe('#111111')

    // Release C first, then stale B: ONLY C commits, never B!
    gateC.resolve(themes['theme-c']!)
    await vi.waitFor(
      () => {
        expect(pane.dataset.workbenchTheme).toBe('theme-c')
        expect(pane.style.getPropertyValue('--wb-code-bg')).toBe('#111133')
      },
      { timeout: browserPollTimeout },
    )
    gateB.resolve(themes['theme-b']!)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(pane.dataset.workbenchTheme).toBe('theme-c')
    expect(pane.style.getPropertyValue('--wb-code-bg')).toBe('#111133')
    expect(committed.some((entry) => entry.themeId === 'theme-b')).toBe(false)
  })

  it('recolors snippet tokens when only tokenColors change and completes cold hover snippet tokenization', async () => {
    let keywordColor = '#ff3333'
    const listeners = new Set<() => void>()
    const source: HighlightingThemeSource = {
      current: () => ({ format: 'vscode', id: 'same-chrome' }),
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    const highlighting = service({
      resolveTheme: async () => keywordTheme('same-chrome', keywordColor, '#121212', '#e8e8e8'),
    })

    const host = mountHost()
    let providerChangeEvents = 0

    const editor = new Editor(host, {
      plugins: [createHighlightingPlugin({ service: highlighting, theme: source })],
    })
    cleanups.push(() => editor.dispose())
    const feature = editor.getFeature(EDITOR_SNIPPET_TOKENS_FEATURE)!
    const sub = feature.onDidChangeProviders(() => {
      providerChangeEvents += 1
    })
    cleanups.push(() => sub.dispose())
    editor.setText('const hostDoc = 1\n', { languageId: 'typescript' })

    // Cold snippet tokenization waits for full recolor() and returns real themed tokens (never empty).
    const coldTokens = await feature.tokenize('const hoverVar = 42', 'typescript')
    expect(coldTokens[0]?.style?.color?.toLowerCase()).toBe('#ff3333')

    // Change ONLY tokenColors (exact same background/foreground, same provider) -> snippet feature fires!
    const beforeEvents = providerChangeEvents
    keywordColor = '#33ccff'
    for (const listener of listeners) listener()
    await vi.waitFor(() => expect(providerChangeEvents).toBeGreaterThan(beforeEvents), {
      timeout: browserPollTimeout,
    })

    const updatedTokens = await feature.tokenize('const hoverVar = 42', 'typescript')
    expect(updatedTokens[0]?.style?.color?.toLowerCase()).toBe('#33ccff')
  })

  it('preserves prepared diff reuse across Editor palette <-> VS Code theme toggles', async () => {
    let selection: HighlightingThemeSelection = { format: 'editor' }
    const listeners = new Set<() => void>()
    const source: HighlightingThemeSource = {
      current: () => selection,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    const highlighting = service({
      resolveTheme: async () => keywordTheme('dark', '#ff7733'),
    })
    const file = createTextDiff({
      oldFile: { path: 'toggle.ts', languageId: 'typescript', text: 'const a = 1\n' },
      newFile: { path: 'toggle.ts', languageId: 'typescript', text: 'const a = 2\n' },
    })
    expect(await highlighting.prepareDiff(file, source)).toBe(true)
    const shown = loanDiffSyntax(highlighting, file, source, 'new')
    const sources = (await shown.sources) ?? []
    expect(sources).toHaveLength(1)
    expect(
      sources[0]!.tokens
        .toTokens()
        .some((token) => token.style.color?.includes('var(--editor-syntax-')),
    ).toBe(true)

    const recolored = new Promise<void>((resolve) => sources[0]!.onDidChangeTokens(resolve))
    selection = { format: 'vscode', id: 'dark' }
    for (const listener of listeners) listener()
    await recolored
    expect(
      sources[0]!.tokens
        .toTokens()
        .find((token) => token.start === 0)
        ?.style.color?.toLowerCase(),
    ).toBe('#ff7733')
    shown.dispose()
  })
})
