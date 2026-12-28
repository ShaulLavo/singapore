import { afterAll, expect, test } from 'vitest'
import { Editor, syntaxHighlighting } from '@singapore-editor/dom'
import { createTreeSitterLanguagePlugin } from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'
import { compareStyles, createReference } from '../bench/reference'
import { createLexicalPlugin, highlightLexical } from '../src/index'
import { languageFor } from '../src/catalog'
import { createLexicalHighlighter, lexicalSource, rust } from '../src/languages'
import { samples } from './fixtures/languages'
import { mount } from './editorFixture'

const reference = createReference()
afterAll(() => reference.dispose())

test('the installed scanner names track Singapore’s language aliases and filenames', () => {
  const languages = new Set(samples.map(({ language }) => String(language)))
  for (const id of ['javascript', 'typescript', 'tsx']) languages.add(id)
  for (const { id, extensions, aliases, filenames } of TREE_SITTER_LANGUAGE_CONTRIBUTIONS) {
    if (!languages.delete(id)) continue
    for (const alias of aliases ?? []) expect(languageFor(alias)?.id, alias).toBe(id)
    for (const ext of extensions ?? []) expect(languageFor(null, 'file' + ext)?.id, ext).toBe(id)
    for (const file of filenames ?? []) expect(languageFor(null, 'path/' + file)?.id, file).toBe(id)
  }
  expect(Array.from(languages)).toEqual([])
})

test.each(samples)(
  'matches real $language worker colors in a snippet and on mounted rows',
  async ({ file, text, language }) => {
    const submitted = '\uFEFF' + text.replaceAll('\n', '\r\n')
    const { tokens, snapshot } = await reference.parse(file, submitted, language)
    expect(tokens.length).toBeGreaterThan(0)
    expect(snapshot.readRange(0, snapshot.length)).toBe(text)
    const first = highlightLexical(text, { filename: file })
    expect(compareStyles(text, first, tokens).different).toBe(0)
    const view = mount([createLexicalPlugin()], { lineHeight: 18 })
    view.editor.setText(submitted, { languageId: language })
    expect(view.editor.getState().initialHighlightStatus).toBe('painted')
    expect(view.snapshot().visibleRows.length).toBeGreaterThanOrEqual(text.split('\n').length)
    expect(compareStyles(text, view.snapshot().tokens, tokens).different).toBe(0)
  },
)

test('Rust preview yields to the parser after an edit during cold start', async () => {
  const parser = createTreeSitterLanguagePlugin(
    TREE_SITTER_LANGUAGE_CONTRIBUTIONS.filter((entry) => entry.id === 'rust'),
  )
  const view = mount([createLexicalPlugin({ mode: 'preview' }), parser])
  const source = 'fn hello() { let x = 1; }'
  view.editor.setText(source, { languageId: 'rust' })
  expect(view.snapshot().tokens.length).toBeGreaterThan(0)
  expect(view.editor.getState().initialHighlightStatus).toBe('loading')
  view.editor.edit({ from: 3, to: 8, text: 'updated' })
  const final = await reference.parse('new.rs', source.replace('hello', 'updated'), 'rust')
  await expect.poll(() => view.editor.getState().initialHighlightStatus).toBe('painted')
  expect(view.snapshot().tokens.toTokens()).toEqual(final.tokens.toTokens())
})

function painted(host: HTMLElement) {
  const words: string[] = []
  for (const group of CSS.highlights.values()) {
    for (const range of group) {
      const node = range.startContainer
      if (host.contains(node))
        words.push(node.textContent!.slice(range.startOffset, range.endOffset))
    }
  }
  return words
}

test('a selected scanner clears only the missing-language diagnostic it can satisfy', async () => {
  const issues: string[] = []
  const { editor } = mount([], {
    defaultText: 'fn main() {}',
    languageId: 'rust',
    onDiagnostic: (issue) => issues.push(issue.code),
  })
  const active = () => editor.inspect().diagnostics.map((issue) => issue.code)
  await expect.poll(active).toEqual(['MISSING_LANGUAGE_PROVIDER'])
  const scanner = editor.add(createLexicalHighlighter([rust]).plugin())
  await expect.poll(active).toEqual([])
  editor.setLanguage('python')
  await expect.poll(active).toEqual(['MISSING_LANGUAGE_PROVIDER'])
  editor.setLanguage('rs')
  await expect.poll(active).toEqual([])
  scanner.dispose()
  await expect.poll(active).toEqual(['MISSING_LANGUAGE_PROVIDER'])
  expect(issues).toHaveLength(3)
})

test('the root editor can paint one selected language without a parser', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:420px;height:180px'
  document.body.append(host)
  const plugin = syntaxHighlighting(lexicalSource(rust))
  const editor = new Editor(host, { plugins: [plugin] })
  try {
    editor.setText('fn run() { /* note */ }')
    await expect.poll(() => painted(host)).toContain('run')
    editor.edit({ from: 3, to: 6, text: 'draw' })
    await expect.poll(() => painted(host)).toContain('draw')
    expect(painted(host)).toContain('/* note */')
    editor.update({ plugins: [] })
    expect(painted(host)).toEqual([])
  } finally {
    editor.dispose()
    host.remove()
  }
})
