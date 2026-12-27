import {
  createEditorTextBuffer,
  toEditorTokenStore,
  type EditorTokenStore,
  type EditorTokenStyle,
  type VscodeTheme,
  styleForTreeSitterCapture,
} from '@singapore-editor/core'
import { createEditorDocumentAnalysis } from '@singapore-editor/core/internals'
import {
  createTreeSitterSyntaxProvider,
  createTreeSitterWorkerOwner,
} from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'

export function createReference(definition?: VscodeTheme) {
  const owner = createTreeSitterWorkerOwner()
  const provider = createTreeSitterSyntaxProvider({
    workerOwner: owner,
    theme: definition
      ? {
          current: () => ({ format: 'vscode', theme: definition.name ?? 'reference' }),
          resolveTheme: async () => definition,
        }
      : undefined,
  })
  for (const entry of TREE_SITTER_LANGUAGE_CONTRIBUTIONS) provider.registerLanguage(entry)

  async function parse(path: string, text: string, languageId: string) {
    const buffer = createEditorTextBuffer(text)
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: path })
    const lease = analysis.borrowStructural({ provider, languageId, syntaxMode: 'full' })
    try {
      if (!lease) throw new Error('No parser for ' + path)
      const snapshot = buffer.getTextSnapshot()
      const result = await lease.refresh(snapshot)
      if (result.degraded) throw new Error('Incomplete reference for ' + path)
      // Both sides must use the buffer's offsets after BOM removal and line ending normalization.
      return { snapshot, tokens: toEditorTokenStore(result.tokens) }
    } finally {
      lease?.dispose()
      analysis.dispose()
    }
  }

  async function dispose() {
    await provider.dispose()
    await owner.dispose()
  }
  return { parse, dispose }
}

function key(s: EditorTokenStyle) {
  return [s.color, s.backgroundColor, s.fontStyle, s.fontWeight, s.textDecoration].join('|')
}
const comment = key(styleForTreeSitterCapture('comment')!)
const string = key(styleForTreeSitterCapture('string')!)

function styles(tokens: EditorTokenStore, length: number) {
  const cells = Array<string | undefined>(length)
  const keys = tokens.styles.map(key)
  const last = tokens.firstStartingAtOrAfter(length)
  tokens.forEachInRange(0, last, (start, end, id) => cells.fill(keys[id], start, end))
  return cells
}

function color(value: string | undefined) {
  return value?.replace(/^#([\da-f])([\da-f])([\da-f])$/i, '#$1$1$2$2$3$3').toLowerCase()
}

function foregrounds(tokens: EditorTokenStore, length: number, base: string) {
  const cells = Array<string>(length).fill(base)
  const palette = tokens.styles.map((style) => color(style.color) ?? base)
  tokens.forEachInRange(0, tokens.firstStartingAtOrAfter(length), (start, end, id) =>
    cells.fill(palette[id]!, start, end),
  )
  return cells
}

/** Count a non-space position only if at least one pass colors it differently from ordinary text. */
export function compareForegrounds(
  text: string,
  first: EditorTokenStore,
  final: EditorTokenStore,
  theme: VscodeTheme,
) {
  const base = color(theme.fg ?? theme.colors?.['editor.foreground'])
  if (!base) throw new Error('The comparison needs an explicit editor.foreground')
  const actual = foregrounds(first, text.length, base)
  const expected = foregrounds(final, text.length, base)
  let units = 0
  let different = 0
  for (let i = 0; i < text.length; i++) {
    if ((actual[i] === base && expected[i] === base) || /\s/.test(text[i]!)) continue
    units++
    if (actual[i] !== expected[i]) different++
  }
  return { units, different }
}

/** Score missing and extra paint alike. Plain space shared by both engines earns no credit. */
export function compareStyles(text: string, first: EditorTokenStore, final: EditorTokenStore) {
  const expected = styles(final, text.length)
  const actual = styles(first, text.length)
  const total = { units: 0, different: 0, codeUnits: 0, codeDifferent: 0 }
  for (let i = 0; i < text.length; i++) {
    const a = actual[i],
      b = expected[i]
    if ((!a && !b) || /\s/.test(text[i]!)) continue
    total.units++
    if (a !== b) total.different++
    if (b === comment || b === string) continue
    total.codeUnits++
    if (a !== b) total.codeDifferent++
  }
  return total
}
