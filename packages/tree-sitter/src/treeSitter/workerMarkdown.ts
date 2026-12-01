import type { MarkdownDocument } from 'tree-sitter-md'
import type {
  TreeSitterCapture,
  TreeSitterDegradedState,
  TreeSitterEditRequest,
  TreeSitterLanguageId,
  TreeSitterParseRequest,
  TreeSitterSyntaxRange,
} from './types'
import { type TreeSitterPieceTableInput, readTreeSitterInputRange } from './source'
import {
  type ParsedLayer,
  type ParsedDocument,
  type SharedInjectedMarkdown,
  type Writable,
  type FlattenedDocument,
  appendItems,
  nextSnapshotUse,
} from './parsedDocument'
import { type CancellationContext, assertNotCancelled } from './workerCancellation'
import { loadMarkdown, loadedMarkdown } from './workerLanguageRuntime'
import type { TreeSitterLanguageScope } from './registry'

export const MAX_INJECTED_MDX_PREPARE_UNITS = 65_536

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

/** Atomically replaces the session's Markdown snapshot and disposes any superseded document. */
export const commitMarkdownSnapshot = (
  runtimeSessionId: string,
  snapshot: MarkdownSnapshot,
): void => {
  const prior = markdownDocuments.get(runtimeSessionId)
  markdownDocuments.set(runtimeSessionId, snapshot)
  if (prior && prior.document !== snapshot.document) prior.document.dispose()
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

export const retainInjectedMarkdown = (shared: SharedInjectedMarkdown): SharedInjectedMarkdown => {
  shared.refCount += 1
  return shared
}

export const releaseInjectedMarkdown = (shared: SharedInjectedMarkdown | undefined): void => {
  if (!shared) return
  shared.refCount -= 1
  if (shared.refCount === 0) shared.document.dispose()
}

/**
 * Builds a fresh Markdown projection for an MDX document without mutating the session's committed
 * snapshot. The caller owns and must either commit or dispose the returned document.
 */
export const prepareMdxMarkdown = async (
  request: TreeSitterParseRequest | TreeSitterEditRequest,
  source: TreeSitterPieceTableInput,
  root: ParsedLayer,
  context: CancellationContext,
): Promise<MarkdownDocument | undefined> => {
  if (request.languageId !== 'mdx') return undefined
  const support = await loadMarkdown()
  assertNotCancelled(context)
  const document = new support.MarkdownDocument()
  try {
    document.setText(
      support.markdownMdxSource(
        readTreeSitterInputRange(source, 0, source.length),
        root.tree.rootNode,
      ),
    )
    return document
  } catch (error) {
    document.dispose()
    throw error
  }
}

export const prebuildInjectedMarkdown = async (
  layers: readonly ParsedLayer[],
  context: CancellationContext,
): Promise<void> => {
  for (const layer of layers) {
    if (layer.kind === 'root' || layer.languageId !== 'mdx' || layer.injectedMarkdown) continue
    const root = layer.tree.rootNode
    if (root.endIndex - root.startIndex > MAX_INJECTED_MDX_PREPARE_UNITS) continue
    const support = await loadMarkdown()
    assertNotCancelled(context)
    const document = new support.MarkdownDocument()
    try {
      document.setText(support.markdownMdxSource(root.text, root, root.startIndex))
      layer.injectedMarkdown = { document, refCount: 1 }
    } catch (error) {
      document.dispose()
      throw error
    }
  }
}

export const appendMarkdownResult = (
  document: ParsedDocument,
  result: Writable<FlattenedDocument>,
  range: TreeSitterSyntaxRange,
  includeCaptures = true,
): void => {
  if (!document.markdown) return
  const markdown = document.markdown
  const support = loadedMarkdown()
  result.records = {
    languageId: 'markdown',
    data: support.markdownRecords(markdown, range),
    linkTargets: markdown.linkTargets(range.startIndex, range.endIndex),
  }
  if (includeCaptures) appendItems(result.captures, support.markdownCaptures(markdown, range))
  appendItems(result.folds, support.markdownFolds(markdown, range))
}

const ensureLayerInjectedMarkdown = async (
  layer: ParsedLayer,
  degraded: TreeSitterDegradedState[],
  assertSnapshotLive?: () => void,
): Promise<SharedInjectedMarkdown | null> => {
  const support = await loadMarkdown()
  assertSnapshotLive?.()
  if (layer.injectedMarkdown) return layer.injectedMarkdown

  const root = layer.tree.rootNode
  const size = root.endIndex - root.startIndex
  if (size > MAX_INJECTED_MDX_PREPARE_UNITS) {
    degraded.push({
      kind: 'optional-phase-failed',
      phase: 'injected mdx markdown',
      message: `Injected MDX fence (${size} units) exceeds ${MAX_INJECTED_MDX_PREPARE_UNITS}-unit preparation limit`,
    })
    return null
  }
  const document = new support.MarkdownDocument()
  try {
    document.setText(support.markdownMdxSource(root.text, root, root.startIndex))
    const shared: SharedInjectedMarkdown = { document, refCount: 1 }
    layer.injectedMarkdown = shared
    return shared
  } catch (error) {
    document.dispose()
    throw error
  }
}

/**
 * Injected MDX is a separate language subject whose resolver sees only that fence's source.
 * Coordinates (`offset`, `row`) are always derived fresh from `layer.tree.rootNode` so carried
 * and shifted fences stay accurate without rebuilding their `MarkdownDocument`.
 */
export const appendInjectedMarkdown = async (
  layer: ParsedLayer,
  result: Writable<FlattenedDocument>,
  requested?: TreeSitterSyntaxRange,
  assertSnapshotLive?: () => void,
  includeCaptures = true,
): Promise<void> => {
  if (layer.kind === 'root' || layer.languageId !== 'mdx') return
  const shared = await ensureLayerInjectedMarkdown(layer, result.degraded, assertSnapshotLive)
  if (!shared) return
  const support = loadedMarkdown()
  const root = layer.tree.rootNode
  const offset = root.startIndex
  const row = root.startPosition.row
  const range = {
    startIndex: Math.max(0, (requested?.startIndex ?? offset) - offset),
    endIndex: Math.min(root.endIndex, requested?.endIndex ?? root.endIndex) - offset,
  }
  if (includeCaptures) {
    const captures = support.markdownCaptures(shared.document, range).map((capture) => ({
      ...capture,
      startIndex: capture.startIndex + offset,
      endIndex: capture.endIndex + offset,
    }))
    appendItems(result.captures, captures)
  }
  const folds = support.markdownFolds(shared.document, range).map((fold) => ({
    ...fold,
    startIndex: fold.startIndex + offset,
    endIndex: fold.endIndex + offset,
    startLine: fold.startLine + row,
    endLine: fold.endLine + row,
  }))
  appendItems(result.folds, folds)
}

export const collectInjectedMarkdownCaptures = async (
  layer: ParsedLayer,
  requested: TreeSitterSyntaxRange,
  degraded: TreeSitterDegradedState[],
  assertSnapshotLive?: () => void,
): Promise<readonly TreeSitterCapture[]> => {
  if (layer.kind === 'root' || layer.languageId !== 'mdx') return []
  const shared = await ensureLayerInjectedMarkdown(layer, degraded, assertSnapshotLive)
  if (!shared) return []
  const support = loadedMarkdown()
  const root = layer.tree.rootNode
  const offset = root.startIndex
  const localStart = Math.max(0, requested.startIndex - offset)
  const localEnd = Math.min(root.endIndex, requested.endIndex) - offset
  if (localEnd <= localStart) return []
  return support
    .markdownCaptures(shared.document, { startIndex: localStart, endIndex: localEnd })
    .map((capture) => ({
      ...capture,
      startIndex: capture.startIndex + offset,
      endIndex: capture.endIndex + offset,
      injectionDepth: layer.depth,
    }))
}

export const disposeLayer = (layer: ParsedLayer): void => {
  releaseInjectedMarkdown(layer.injectedMarkdown)
  layer.injectedMarkdown = undefined
  layer.tree.delete()
}

export type PrepareMarkdownSnapshotInput = {
  readonly runtimeSessionId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly languageScope: TreeSitterLanguageScope | undefined
  readonly readOnly: boolean
  readonly document: MarkdownDocument
  readonly ownedNewMarkdown: MarkdownDocument | null
  readonly source: TreeSitterPieceTableInput
  readonly oldDocument: ParsedDocument | null
  readonly detachedOldDocument: boolean
  readonly inputEdits: readonly TreeSitterEditRequest['inputEdits'][number][]
  readonly context: CancellationContext
  readonly prepareFences: (
    parsed: ParsedDocument,
    context: CancellationContext,
    oldDocument: ParsedDocument | null,
    inputEdits: readonly TreeSitterEditRequest['inputEdits'][number][],
  ) => Promise<ParsedDocument>
  readonly assertSessionActive: (runtimeSessionId: string) => void
  readonly replaceSnapshot: (runtimeSessionId: string, snapshot: ParsedDocument) => void
  readonly disposeSnapshot: (snapshot: ParsedDocument) => void
}

export const prepareAndCommitMarkdownSnapshot = async (
  input: PrepareMarkdownSnapshotInput,
): Promise<ParsedDocument> => {
  const { runtimeSessionId, snapshotVersion, languageScope, context } = input
  const retainedSource = input.source.retain()
  let ownedNewMarkdown = input.ownedNewMarkdown
  let committed = false
  let prepared: ParsedDocument | null = null
  try {
    const parsed: ParsedDocument = {
      readOnly: input.readOnly,
      markdown: input.document,
      snapshotVersion,
      languageId: input.languageId,
      languageScope,
      source: retainedSource,
      layers: [],
      degraded: [],
      missingLanguages: [],
      size: input.source.length,
      lastUsed: nextSnapshotUse(),
    }
    prepared = await input.prepareFences(parsed, context, input.oldDocument, input.inputEdits)
    input.assertSessionActive(runtimeSessionId)
    assertNotCancelled(context)
    if (ownedNewMarkdown) {
      commitMarkdownSnapshot(runtimeSessionId, {
        document: ownedNewMarkdown,
        snapshotVersion,
        languageScope,
      })
      ownedNewMarkdown = null
    }
    input.replaceSnapshot(runtimeSessionId, prepared)
    committed = true
    return prepared
  } catch (error) {
    if (!committed) {
      if (prepared) input.disposeSnapshot(prepared)
      else retainedSource.dispose()
      ownedNewMarkdown?.dispose()
    }
    throw error
  } finally {
    if (input.detachedOldDocument && input.oldDocument) input.disposeSnapshot(input.oldDocument)
  }
}
