import {
  createLexicalHighlighter,
  css,
  javascript,
  json,
  tsx,
  typescript,
} from '@singapore-editor/lexical/languages'
import { createVscodeLexicalTheme } from '@singapore-editor/lexical/vscode'
import type { HighlightingThemeSource } from '@singapore-editor/highlighting'
import { findDemoTheme } from './demo/themes.ts'

// The demo's editable code files share the scanners. Each view owns its viewport cache.
const languages = createLexicalHighlighter([typescript, javascript, tsx, css, json])
export const lexicalPreview = languages.plugin({ mode: 'preview' })

export function demoPreview(source: HighlightingThemeSource) {
  const theme = createVscodeLexicalTheme({
    current() {
      const selected = source.current()
      return selected.format === 'vscode' ? findDemoTheme(selected.id).vscode : undefined
    },
    subscribe: source.subscribe?.bind(source),
  })
  return languages.plugin({ mode: 'preview', theme })
}

export function previewCode(value: string, language: string) {
  return languages.highlight(value, { language }).toTokens()
}
