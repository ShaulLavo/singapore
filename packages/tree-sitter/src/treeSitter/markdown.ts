import { MarkdownLanguage } from './types'
import { CAPTURES, init, Kind, MarkdownDocument } from 'tree-sitter-md'
import { Language, type Node, type Range } from 'web-tree-sitter'
import type { TextEdit } from '@singapore-editor/core'
import type { FoldRange, TreeSitterCapture, TreeSitterSyntaxRange } from './types'

// The worker imports this module on its first Markdown document; the class comes with it.
export { MarkdownDocument }

/** tree-sitter-md's grammars, from the Markdown language registration. */
export type MarkdownGrammarUrls = {
  readonly grammar: string
  readonly resolver: string
}

let initialization: Promise<void> | undefined
export const initializeMarkdown = (urls: MarkdownGrammarUrls): Promise<void> => {
  initialization ??= Language.load(urls.grammar)
    // tree-sitter-md fetches a string; resolving it as before turns a Node file path into a
    // `file:` URL it reads from disk. Omit `mathGrammar` so default init loads zero math WASM.
    .then((language) =>
      init({
        grammar: language,
        resolver: new URL(urls.resolver, import.meta.url),
      }),
    )
    .catch((error) => {
      initialization = undefined
      throw error
    })
  return initialization
}

const compareEditsDescending = (left: TextEdit, right: TextEdit): number => {
  if (left.from !== right.from) return right.from - left.from
  return right.to - left.to
}

export function editMarkdown(document: MarkdownDocument, edits: readonly TextEdit[]): void {
  if (edits.length === 0) return
  if (edits.length === 1) {
    const edit = edits[0]!
    document.edit(edit.from, edit.to, edit.text)
    return
  }
  // PieceTableTextBuffer applies edits in stable descending order so later tied inserts land
  // in front. Reversing that order produces ascending non-overlapping left-to-right splices
  // with identical same-offset semantics for native editBatch().
  const descending = edits.toSorted(compareEditsDescending)
  descending.reverse()
  const ordered = descending.map((edit) => ({
    start: edit.from,
    oldEnd: edit.to,
    inserted: edit.text,
  }))
  document.editBatch(ordered)
}

export function markdownCaptures(
  document: MarkdownDocument,
  range: TreeSitterSyntaxRange,
): TreeSitterCapture[] {
  const packed = document.highlights(range.startIndex, range.endIndex)
  const captures: TreeSitterCapture[] = []
  for (let index = 0; index < packed.length; index += 3) {
    const captureName = CAPTURES[packed[index + 2]!]!
    if (!captureName || packed[index]! >= range.endIndex || packed[index + 1]! <= range.startIndex)
      continue
    captures.push({
      startIndex: packed[index]!,
      endIndex: packed[index + 1]!,
      captureName,
      languageId: MarkdownLanguage.markdown,
    })
  }
  const records = document.decorations(range.startIndex, range.endIndex)
  for (let index = 0; index < records.length; index += 4) {
    if (records[index + 2] !== Kind.CodeBlock) continue
    const startIndex = records[index]!,
      endIndex = records[index + 1]!
    if (startIndex >= range.endIndex || endIndex <= range.startIndex) continue
    captures.push({
      startIndex,
      endIndex,
      captureName: 'none',
      languageId: MarkdownLanguage.markdown,
    })
  }
  return captures
}

export function markdownFolds(
  document: MarkdownDocument,
  range: TreeSitterSyntaxRange,
): FoldRange[] {
  const packed = document.folds(range.startIndex, range.endIndex)
  const folds: FoldRange[] = []
  for (let index = 0; index < packed.length; index += 2) {
    const startIndex = packed[index]!,
      endIndex = packed[index + 1]!
    const startLine = markdownPoint(document, startIndex).row
    const endLine = markdownPoint(document, Math.max(startIndex, endIndex - 1)).row
    if (endLine <= startLine) continue
    folds.push({
      startIndex,
      endIndex,
      startLine,
      endLine,
      type: 'markdown',
      languageId: MarkdownLanguage.markdown,
    })
  }
  return folds
}

export function markdownRange(
  document: MarkdownDocument,
  startIndex: number,
  endIndex: number,
): Range {
  return {
    startIndex,
    endIndex,
    startPosition: markdownPoint(document, startIndex),
    endPosition: markdownPoint(document, endIndex),
  }
}

function markdownPoint(document: MarkdownDocument, index: number) {
  let low = 0,
    high = document.lineCount
  while (low + 1 < high) {
    const middle = (low + high) >>> 1
    if (document.rowStart(middle) <= index) low = middle
    else high = middle
  }
  return { row: low, column: index - document.rowStart(low) }
}

// Preserve offsets and line breaks while the MDX tree owns JavaScript and JSX syntax.
export function markdownMdxSource(text: string, root: Node, offset = 0): string {
  const ranges = root.descendantsOfType([
    'markdown_inline',
    'jsx_text',
    'link_reference_definition',
  ])
  ranges.sort((a, b) => a.startIndex - b.startIndex)
  const chunks: string[] = []
  let end = 0
  for (const range of ranges) {
    const start = range.startIndex - offset,
      finish = range.endIndex - offset
    if (start < end) continue
    chunks.push(text.slice(end, start).replace(/[^\n\r]/g, ' '), text.slice(start, finish))
    end = finish
  }
  chunks.push(text.slice(end).replace(/[^\n\r]/g, ' '))
  return chunks.join('')
}

export function markdownRecords(
  document: MarkdownDocument,
  range: TreeSitterSyntaxRange,
): Uint32Array {
  const records = document.decorations(range.startIndex, range.endIndex)
  const links: TreeSitterSyntaxRange[] = []
  for (let index = 0; index < records.length; index += 4) {
    const kind = records[index + 2]!
    if (kind !== Kind.Link && kind !== Kind.Image) continue
    if (records[index]! >= range.endIndex || records[index + 1]! <= range.startIndex) continue
    links.push({ startIndex: records[index]!, endIndex: records[index + 1]! })
  }
  const covers = markdownLinkCoverage(links)
  const visible: number[] = []
  for (let index = 0; index < records.length; index += 4) {
    const start = records[index]!,
      end = records[index + 1]!,
      kind = records[index + 2]!
    if ((start >= range.endIndex || end <= range.startIndex) && !covers(start, end)) continue
    visible.push(start, end, kind, records[index + 3]!)
  }
  return Uint32Array.from(visible)
}

function markdownLinkCoverage(links: readonly TreeSitterSyntaxRange[]) {
  if (links.length === 0) return () => false
  const ordered = links.toSorted((a, b) => a.startIndex - b.startIndex)
  let farthest = 0
  const lastEnds = ordered.map((link) => (farthest = Math.max(farthest, link.endIndex)))
  return (start: number, end: number): boolean => {
    let low = 0
    let high = ordered.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (ordered[middle]!.startIndex <= start) low = middle + 1
      else high = middle
    }
    return low > 0 && lastEnds[low - 1]! >= end
  }
}

export function readPresentation(
  document: MarkdownDocument,
  input: 'open' | 'ended',
): import('../markdownPresentation').MarkdownPresentation {
  const start = performance.now()
  const { root, source } = document.presentation({ input })
  const prefix = document.decorations(0, Math.min(1, source.length))
  let frontmatter: string | null = null
  for (let i = 0; i < prefix.length; i += 4) {
    if (prefix[i + 2] === Kind.Frontmatter) frontmatter = source.slice(prefix[i], prefix[i + 1])
  }
  return { root, frontmatter, extractionMs: performance.now() - start }
}
