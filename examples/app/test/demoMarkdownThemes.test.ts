import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import { createHighlightingPlugin, createHighlightingService } from '@singapore-editor/highlighting'
import * as markdownModule from '@singapore-editor/markdown'
import {
  buildSyncedEditorTheme,
  createDemoHighlightingThemeSource,
  DEMO_THEMES,
  findDemoTheme,
  type DemoThemePreset,
} from '../src/demo/themes.ts'

const SAMPLE_MARKDOWN = [
  '# Heading Title',
  '',
  'Plain **boldword** *italicword* `codeword`',
  '',
  'Link [**archlink**](https://example.org/dest) and [`codelink`](https://example.org/code) and <https://example.org/auto>',
].join('\n')

function ruleScopes(scope: string | readonly string[] | undefined): readonly string[] {
  if (!scope) return []
  return Array.isArray(scope) ? scope : [scope]
}

function expectedColorForScope(preset: DemoThemePreset, scopeName: string): string {
  for (const rule of preset.vscode.tokenColors ?? []) {
    if (ruleScopes(rule.scope).includes(scopeName) && rule.settings?.foreground) {
      return rule.settings.foreground.toLowerCase()
    }
  }
  throw new Error(`Theme ${preset.id} is missing foreground color for ${scopeName}`)
}

function relativeLuminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16)
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
    const normalized = channel / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}

function contrastRatio(firstHex: string, secondHex: string): number {
  const first = relativeLuminance(firstHex)
  const second = relativeLuminance(secondHex)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

function normalizeCssColor(color: string): string {
  const probe = document.createElement('span')
  probe.style.color = color
  document.body.appendChild(probe)
  const resolved = getComputedStyle(probe).color
  probe.remove()
  return resolved
}

function readHighlightRuleColors(): Map<string, string> {
  const colors = new Map<string, string>()
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSStyleRule)) continue
      const match = /::highlight\(([^)]+)\)/.exec(rule.selectorText)
      if (!match) continue
      const name = match[1]!
      const color = rule.style.color
      if (color) colors.set(name, normalizeCssColor(color))
    }
  }
  return colors
}

function findTextPosition(
  container: HTMLElement,
  needle: string,
): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const textNode = current as Text
    const index = textNode.data.indexOf(needle)
    if (index >= 0) {
      return { node: textNode, offset: index }
    }
  }
  return null
}

function highlightCoversPosition(
  highlight: Iterable<AbstractRange>,
  pos: { readonly node: Text; readonly offset: number },
): boolean {
  for (const range of highlight) {
    if (range.startContainer !== pos.node || range.endContainer !== pos.node) continue
    if (range.startOffset <= pos.offset && pos.offset < range.endOffset) return true
  }
  return false
}

function paintedColorForText(container: HTMLElement, needle: string): string | null {
  const pos = findTextPosition(container, needle)
  if (!pos) return null
  const registry = (
    globalThis.CSS as
      | { highlights?: Iterable<[string, Iterable<AbstractRange> & { readonly size: number }]> }
      | undefined
  )?.highlights
  if (!registry) return null
  const ruleColors = readHighlightRuleColors()
  let winner: string | null = null
  for (const [name, highlight] of registry) {
    const color = ruleColors.get(name)
    if (!color || highlight.size === 0) continue
    if (highlightCoversPosition(highlight, pos)) {
      winner = color
    }
  }
  return winner
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = performance.now()
  while (!predicate()) {
    if (performance.now() - start > timeoutMs) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

describe('Demo Markdown themes and canonical markdown exports', () => {
  const cleanup: (() => void)[] = []

  afterEach(() => {
    while (cleanup.length > 0) {
      cleanup.pop()?.()
    }
  })

  it('removes deprecated createMarkdownPreviewPlugin and createMarkdownAuthoringPlugin exports', () => {
    const exported = Object.keys(markdownModule)
    expect(exported).toContain('createMarkdownPlugin')
    expect(exported).toContain('reconfigureMarkdownPlugin')
    expect(exported).not.toContain('createMarkdownPreviewPlugin')
    expect(exported).not.toContain('createMarkdownAuthoringPlugin')
  })

  it('defines distinct markup.* colors across all 8 demo themes and paints them via highlighting', async () => {
    expect(DEMO_THEMES).toHaveLength(8)

    for (const preset of DEMO_THEMES) {
      const heading = expectedColorForScope(preset, 'markup.heading')
      const bold = expectedColorForScope(preset, 'markup.bold')
      const italic = expectedColorForScope(preset, 'markup.italic')
      const code = expectedColorForScope(preset, 'markup.inline.raw.string')
      const link = expectedColorForScope(preset, 'markup.underline.link')
      const linkTitle = expectedColorForScope(preset, 'string.other.link.title')
      const foreground = preset.vscode.colors?.['editor.foreground']?.toLowerCase()

      const distinct = new Set([heading, bold, italic, code, link, linkTitle])
      expect(distinct.size).toBe(6)
      expect(distinct.has(foreground ?? '')).toBe(false)

      const background = preset.vscode.colors?.['editor.background']
      expect(background).toBeTruthy()
      for (const tokenColor of distinct) {
        expect(
          contrastRatio(background!, tokenColor),
          `${preset.id}: ${tokenColor} on ${background} must meet WCAG AA (4.5:1)`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }

    const host = document.createElement('div')
    host.style.width = '760px'
    host.style.height = '320px'
    document.body.appendChild(host)
    cleanup.push(() => host.remove())

    const highlightingTheme = createDemoHighlightingThemeSource(DEMO_THEMES[0]!.id)
    const highlightingService = createHighlightingService({
      resolveTheme: async (id) => findDemoTheme(id).vscode,
    })
    cleanup.push(() => highlightingService.dispose())

    const markdownPlugin = markdownModule.createMarkdownPlugin({ mode: 'source' })
    const editor = new Editor(host, {
      theme: buildSyncedEditorTheme(DEMO_THEMES[0]!),
      plugins: [
        createHighlightingPlugin({
          name: 'test.demo.markdown.themes',
          service: highlightingService,
          theme: highlightingTheme,
        }),
        markdownPlugin,
      ],
    })
    cleanup.push(() => editor.dispose())
    editor.setText(SAMPLE_MARKDOWN, { languageId: 'markdown' })

    for (const preset of DEMO_THEMES) {
      highlightingTheme.setThemeId(preset.id)
      editor.setTheme(buildSyncedEditorTheme(preset))

      const expectedHeading = normalizeCssColor(expectedColorForScope(preset, 'markup.heading'))
      const expectedBold = normalizeCssColor(expectedColorForScope(preset, 'markup.bold'))
      const expectedItalic = normalizeCssColor(expectedColorForScope(preset, 'markup.italic'))
      const expectedCode = normalizeCssColor(
        expectedColorForScope(preset, 'markup.inline.raw.string'),
      )
      const expectedLink = normalizeCssColor(expectedColorForScope(preset, 'markup.underline.link'))

      await waitForCondition(
        () =>
          paintedColorForText(host, 'Heading') === expectedHeading &&
          paintedColorForText(host, 'boldword') === expectedBold &&
          paintedColorForText(host, 'italicword') === expectedItalic &&
          paintedColorForText(host, 'codeword') === expectedCode &&
          paintedColorForText(host, 'https://example.org/dest') === expectedLink &&
          paintedColorForText(host, 'https://example.org/auto') === expectedLink,
      )

      const colors = new Set([
        paintedColorForText(host, 'Heading'),
        paintedColorForText(host, 'boldword'),
        paintedColorForText(host, 'italicword'),
        paintedColorForText(host, 'codeword'),
        paintedColorForText(host, 'https://example.org/auto'),
      ])
      expect(colors.size).toBe(5)
    }

    // Verify reveal and visual modes project <a> anchors with formatted children and keep autolink color.
    const activePreset = DEMO_THEMES[DEMO_THEMES.length - 1]!
    const expectedAutoLink = normalizeCssColor(
      expectedColorForScope(activePreset, 'markup.underline.link'),
    )
    for (const mode of ['reveal', 'visual'] as const) {
      markdownPlugin.configure({ mode })
      await waitForCondition(() => {
        const anchors = Array.from(
          host.querySelectorAll<HTMLAnchorElement>('a.editor-markdown-link'),
        )
        const hasBoldAnchor = anchors.some(
          (anchor) =>
            anchor.textContent?.includes('archlink') &&
            anchor.querySelector('.editor-markdown-strong') !== null,
        )
        const hasCodeAnchor = anchors.some(
          (anchor) =>
            anchor.textContent?.includes('codelink') &&
            anchor.querySelector('.editor-markdown-code') !== null,
        )
        return hasBoldAnchor && hasCodeAnchor
      })
      expect(paintedColorForText(host, 'https://example.org/auto')).toBe(expectedAutoLink)
    }
  })
})
