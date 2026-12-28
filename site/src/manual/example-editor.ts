import type { EditorTokenStore } from '@singapore-editor/core'
import {
  createBracketMatchPlugin,
  createOccurrenceHighlightPlugin,
  createPaintSnapshotPlugin,
  Editor,
} from '@singapore-editor/dom'
import { createTreeSitterLanguagePlugin } from '@singapore-editor/tree-sitter'
import { createLineGutterPlugin } from '@singapore-editor/gutters'
import { createLexicalPlugin } from '@singapore-editor/lexical'
import { fenceLanguage, hasLexicalPreview, languageContribution } from './languages'
import { paletteTheme } from './theme'

export type ExampleEditor = ReturnType<typeof mountExample>
export function mountExample(
  host: HTMLElement,
  options: {
    text: string
    language: string
    tokens?: EditorTokenStore
    label: string
    snapshot?: string
    fallbackFont?: boolean
    maxHeight?: number
  },
) {
  const language = fenceLanguage(options.language)
  if (language === null) throw new TypeError(`No Singapore grammar for ${options.language}`)
  const preview = !options.tokens && hasLexicalPreview(language)
  const plugins = [createLineGutterPlugin({ minWidth: 40 }), createPaintSnapshotPlugin()]
  if (preview) plugins.push(createLexicalPlugin({ mode: 'preview' }))
  if (language !== 'text' && !options.tokens)
    plugins.push(createTreeSitterLanguagePlugin([languageContribution(language)]))
  const element = document.createElement('div')
  element.className = 'sg-example-editor'
  host.append(element)
  let syntaxSettled = false
  const editor = new Editor(element, {
    presentationReady: false,
    height: 'content',
    maxHeight: options.maxHeight,
    onInitialPaint: (event) => {
      if (event.phase === 'highlight-settled') syntaxSettled = true
    },
    wordWrap: true,
    wordWrapBreak: 'word',
    fontFamily: options.fallbackFont ? '"Singapore Mono Fallback", monospace' : '"JetBrains Mono"',
    fontSize: 14,
    // Keep the captured spans' text boundaries when Make live reveals the editor.
    tokenPainting: 'spans',
    lineHeight: 22,
    tabSize: 2,
    snapshot: options.snapshot,
    theme: paletteTheme(host, 'code-bg'),
    gutterScroll: 'content',
    cursorLineHighlight: { gutterNumber: true },
    plugins,
  })
  element.setAttribute('aria-label', options.label)
  element.querySelector('textarea')?.setAttribute('aria-label', options.label)
  editor.update({ tabMovesFocus: true })
  editor.openDocument({
    documentId: 'example',
    text: options.text,
    languageId: language,
    tokens: options.tokens,
  })
  const interaction = new AbortController()
  const interact = () => {
    // Activation focuses the input; only a deliberate caret or keyboard action changes the ink.
    interaction.abort()
    element.dataset.exampleInteracted = ''
    editor.addPlugin(createBracketMatchPlugin())
    editor.addPlugin(createOccurrenceHighlightPlugin())
  }
  element.addEventListener('pointerdown', interact, { capture: true, signal: interaction.signal })
  element.addEventListener('keydown', interact, { capture: true, signal: interaction.signal })
  let disposed = false
  return {
    editor,
    element,
    preview,
    async ready() {
      const started = performance.now()
      editor.setPresentationReady(true)
      while (!syntaxSettled || editor.getPresentationState() !== 'live') {
        if (performance.now() - started > 15000)
          throw new TypeError(`Example paint did not become ready for ${language}`)
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    },
    refreshTheme() {
      editor.update({ theme: paletteTheme(host, 'code-bg') })
    },
    dispose() {
      if (disposed) return
      disposed = true
      interaction.abort()
      editor.dispose()
      element.remove()
    },
  }
}
