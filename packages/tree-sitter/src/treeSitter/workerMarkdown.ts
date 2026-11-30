import type { Tree } from 'web-tree-sitter'
import type { MarkdownDocument } from 'tree-sitter-md'
import type { TreeSitterParseRequest, TreeSitterEditRequest, TreeSitterSyntaxRange } from './types'
import { type TreeSitterPieceTableInput, readTreeSitterInputRange } from './source'
import {
  type ParsedLayer,
  type ParsedDocument,
  type Writable,
  type FlattenedDocument,
  appendItems,
} from './parsedDocument'
import { loadMarkdown, loadedMarkdown } from './workerLanguageRuntime'
import type { TreeSitterLanguageScope } from './registry'

const injectedMarkdown = new WeakMap<
  Tree,
  { document: MarkdownDocument; offset: number; row: number }
>()

type MarkdownSnapshot = {
  readonly document: MarkdownDocument
  readonly snapshotVersion: number
  readonly languageScope?: TreeSitterLanguageScope
}

const markdownDocuments = new Map<string, MarkdownSnapshot>()

export const getMarkdownSnapshot = (runtimeSessionId: string): MarkdownSnapshot | undefined =>
  markdownDocuments.get(runtimeSessionId)

export const setMarkdownSnapshot = (runtimeSessionId: string, snapshot: MarkdownSnapshot): void => {
  markdownDocuments.set(runtimeSessionId, snapshot)
}

export const disposeMarkdownDocument = (runtimeSessionId: string): void => {
  markdownDocuments.get(runtimeSessionId)?.document.dispose()
  markdownDocuments.delete(runtimeSessionId)
}

export const disposeAllMarkdownDocuments = (): void => {
  for (const state of markdownDocuments.values()) state.document.dispose()
  markdownDocuments.clear()
}

export const retainedMarkdownSnapshots = (): Iterable<MarkdownSnapshot> =>
  markdownDocuments.values()

export const injectedMarkdownDocument = (tree: Tree): MarkdownDocument | undefined =>
  injectedMarkdown.get(tree)?.document

export const prepareMdxMarkdown = async (
  request: TreeSitterParseRequest | TreeSitterEditRequest,
  source: TreeSitterPieceTableInput,
  root: ParsedLayer,
): Promise<MarkdownDocument | undefined> => {
  if (request.languageId !== 'mdx') return undefined
  const support = await loadMarkdown()
  const document =
    markdownDocuments.get(request.runtimeSessionId)?.document ?? new support.MarkdownDocument()
  document.setText(
    support.markdownMdxSource(
      readTreeSitterInputRange(source, 0, source.length),
      root.tree.rootNode,
    ),
  )
  markdownDocuments.set(request.runtimeSessionId, {
    document,
    snapshotVersion: request.snapshotVersion,
  })
  return document
}

export const appendMarkdownResult = (
  document: ParsedDocument,
  result: Writable<FlattenedDocument>,
  range: TreeSitterSyntaxRange,
): void => {
  if (!document.markdown) return
  const markdown = document.markdown
  const support = loadedMarkdown()
  result.records = {
    languageId: 'markdown',
    data: support.markdownRecords(markdown, range, (links) => {
      const hasReference = links.some(
        (link) =>
          readTreeSitterInputRange(document.source, link.endIndex - 1, link.endIndex) === ']',
      )
      if (!hasReference) return new Uint32Array()
      return (document.markdownDefinitions ??= support.markdownDefinitions(markdown, document.size))
    }),
  }
  appendItems(result.captures, support.markdownCaptures(markdown, range))
  appendItems(result.folds, support.markdownFolds(markdown, range))
}

// Injected MDX is a separate language subject. Its resolver sees only that fence's source.
export const appendInjectedMarkdown = async (
  layer: ParsedLayer,
  result: Writable<FlattenedDocument>,
  requested?: TreeSitterSyntaxRange,
): Promise<void> => {
  if (layer.kind === 'root' || layer.languageId !== 'mdx') return
  const support = await loadMarkdown()
  let scope = injectedMarkdown.get(layer.tree)
  if (!scope) {
    const root = layer.tree.rootNode
    const document = new support.MarkdownDocument()
    document.setText(support.markdownMdxSource(root.text, root, root.startIndex))
    scope = { document, offset: root.startIndex, row: root.startPosition.row }
    injectedMarkdown.set(layer.tree, scope)
  }
  const { document, offset, row } = scope
  const range = {
    startIndex: Math.max(0, (requested?.startIndex ?? offset) - offset),
    endIndex:
      Math.min(layer.tree.rootNode.endIndex, requested?.endIndex ?? layer.tree.rootNode.endIndex) -
      offset,
  }
  const captures = support.markdownCaptures(document, range).map((capture) => ({
    ...capture,
    startIndex: capture.startIndex + offset,
    endIndex: capture.endIndex + offset,
  }))
  const folds = support.markdownFolds(document, range).map((fold) => ({
    ...fold,
    startIndex: fold.startIndex + offset,
    endIndex: fold.endIndex + offset,
    startLine: fold.startLine + row,
    endLine: fold.endLine + row,
  }))
  appendItems(result.captures, captures)
  appendItems(result.folds, folds)
}

export const disposeLayer = (layer: ParsedLayer): void => {
  injectedMarkdown.get(layer.tree)?.document.dispose()
  injectedMarkdown.delete(layer.tree)
  layer.tree.delete()
}
