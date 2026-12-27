import { ParseAckStatus } from './types'
import { packedEditorTokenTransfers } from '@singapore-editor/core'
import type { Parser, Tree } from 'web-tree-sitter'
import { treeRangeHasErrors } from './mergeUnits'
import {
  nextSnapshotUse,
  type FlattenedDocument,
  type ParsedDocument,
  type ParsedLayer,
} from './parsedDocument'
import {
  TREE_SITTER_BOOTSTRAP_UNITS,
  limitTreeSitterInput,
  readTreeSitterInputRange,
  type TreeSitterPieceTableInput,
} from './source'
import type {
  TreeSitterDegradedState,
  TreeSitterEditRequest,
  TreeSitterLanguageId,
  TreeSitterParseAckResult,
  TreeSitterParseInvalidation,
  TreeSitterParseRequest,
  TreeSitterParseResult,
  TreeSitterRangeRequest,
  TreeSitterRangeResult,
  TreeSitterSyntaxRange,
  TreeSitterWorkerResponse,
} from './types'
import {
  RangeSnapshotReleased,
  assertNotCancelled,
  currentGrammarReplacementVersion,
  measurePhase,
  nowMs,
  phaseTimings,
  type CancellationContext,
} from './workerCancellation'
import { flattenDocumentRange, type ThemeFlattenContext } from './workerDocumentAnalysis'
import { ensureRuntime, retainRuntime, type Runtime } from './workerLanguageRuntime'
import { disposeCachedSnapshot, snapshotUsesLanguage } from './workerSnapshots'
import { normalizedSyntaxRange } from './workerSyntaxRanges'
import { parseRootLayer } from './workerTreeParsing'

export type BootstrapPreview = Omit<ParsedDocument, 'layers'> & {
  readonly layers: readonly [ParsedLayer]
}

/**
 * An edit whose reparse outlasted one parse slice, paused. The complete analysis resumes it, so
 * the edit costs what an incremental reparse costs, not a parse from scratch.
 */
export type StagedEdit = {
  readonly languageId: TreeSitterLanguageId
  readonly grammarVersion: number
  readonly parser: Parser
  readonly reusableTree: Tree
  readonly oldDocument: ParsedDocument
  readonly inputEdits: TreeSitterEditRequest['inputEdits']
}

export const bootstrapDocuments = new Map<
  string,
  {
    readonly snapshotVersion: number
    readonly languageId: TreeSitterLanguageId
    readonly grammarVersion: number
    readonly source: TreeSitterPieceTableInput
    preview: BootstrapPreview | null
    edit: StagedEdit | null
  }
>()

export const parseAckResult = (
  request: Pick<
    TreeSitterParseRequest | TreeSitterEditRequest,
    'documentId' | 'languageId' | 'snapshotVersion'
  > & { readonly source?: TreeSitterParseRequest['source'] },
  changedRanges: readonly TreeSitterSyntaxRange[],
  timings: TreeSitterParseAckResult['timings'],
  degraded: readonly TreeSitterDegradedState[] = [],
  missingLanguages: readonly string[] = [],
  invalidation?: TreeSitterParseInvalidation,
): Extract<TreeSitterParseAckResult, { status: typeof ParseAckStatus.parsed }> => ({
  documentId: request.documentId,
  snapshotVersion: request.snapshotVersion,
  languageId: request.languageId,
  status: ParseAckStatus.parsed,
  source: request.source
    ? { identity: request.source.identity, point: request.source.point }
    : undefined,
  missingLanguages,
  changedRanges,
  invalidation,
  degraded,
  timings,
})

export const resultStatistics = (
  document: ParsedDocument,
  result: FlattenedDocument,
  context: CancellationContext,
  range?: TreeSitterSyntaxRange,
): Readonly<Record<string, number>> => ({
  layers: document.layers.length,
  rawCaptures: context.counts?.get('rawCaptures') ?? 0,
  uniqueCaptures: context.counts?.get('uniqueCaptures') ?? 0,
  duplicateCaptures:
    (context.counts?.get('rawCaptures') ?? 0) - (context.counts?.get('uniqueCaptures') ?? 0),
  tokens: result.tokensPacked?.starts.length ?? 0,
  transferredTokenBytes:
    (result.tokensPacked?.starts.byteLength ?? 0) +
    (result.tokensPacked?.ends.byteLength ?? 0) +
    (result.tokensPacked?.styleIds.byteLength ?? 0),
  rangeStart: range?.startIndex ?? 0,
  rangeEnd: range?.endIndex ?? document.size,
})

export const sourceTag = (
  source: TreeSitterPieceTableInput,
): NonNullable<TreeSitterParseResult['source']> => ({
  identity: source.read.identity,
  point: source.read.point,
})

export const disposeBootstrap = (runtimeSessionId: string): void => {
  const staged = bootstrapDocuments.get(runtimeSessionId)
  if (!staged) return
  if (staged.preview) disposeCachedSnapshot(staged.preview)
  if (staged.edit) disposeStagedEdit(staged.edit)
  staged.source.dispose()
  bootstrapDocuments.delete(runtimeSessionId)
}

export const disposeStagedEdit = (edit: StagedEdit): void => {
  edit.parser.delete()
  edit.reusableTree.delete()
}

const parseBootstrapPreview = (
  request: TreeSitterRangeRequest,
  completeSource: TreeSitterPieceTableInput,
  runtime: Runtime,
  end: number,
  context: CancellationContext,
): BootstrapPreview => {
  const source = limitTreeSitterInput(completeSource, end)
  let root: ParsedLayer | null = null
  try {
    root = measurePhase(context, 'bootstrapRoot', () =>
      parseRootLayer(runtime, source, null, context),
    )
    return {
      readOnly: true,
      snapshotVersion: request.snapshotVersion,
      languageId: request.languageId,
      source: source.retain(),
      layers: [root],
      degraded: [],
      missingLanguages: [],
      size: source.length,
      lastUsed: nextSnapshotUse(),
    }
  } catch (error) {
    root?.tree.delete()
    throw error
  } finally {
    source.dispose()
  }
}

// Source parsed past the requested range, so that constructs which are still open at its end
// (parameter lists, generics, JSX) see the text that settles them. 16K units costs about 3 ms.
const BOOTSTRAP_LOOKAHEAD_UNITS = 16_384

// After the full lookahead, the cut moves on to the next line end when one is near. A cut inside a
// string or comment can make recovery wrap everything before it in one ERROR node; a cut between
// lines leaves a MISSING delimiter at the cut.
const BOOTSTRAP_LINE_END_SEARCH_UNITS = 4096

const bootstrapPreviewEnd = (source: TreeSitterPieceTableInput, rangeEnd: number): number => {
  const prefixEnd = Math.min(source.length, TREE_SITTER_BOOTSTRAP_UNITS)
  const end = Math.min(prefixEnd, rangeEnd + BOOTSTRAP_LOOKAHEAD_UNITS)
  const limit = Math.min(prefixEnd, end + BOOTSTRAP_LINE_END_SEARCH_UNITS)
  if (limit <= end) return end
  const newline = readTreeSitterInputRange(source, end, limit).indexOf('\n')
  return newline === -1 ? end : end + newline + 1
}

// The lookahead to fall back on near the end of the prefix, where the full one does not fit. The
// prefix limit can fall inside a comment or string that a cut this close to the range stops short of.
const BOOTSTRAP_SHORT_LOOKAHEAD_UNITS = 4096

/** Where to cut the prefix for a range that ends at `rangeEnd`, most lookahead first. */
const bootstrapPreviewEnds = (
  source: TreeSitterPieceTableInput,
  rangeEnd: number,
): readonly number[] => {
  const prefixEnd = Math.min(source.length, TREE_SITTER_BOOTSTRAP_UNITS)
  const end = bootstrapPreviewEnd(source, rangeEnd)
  if (rangeEnd + BOOTSTRAP_LOOKAHEAD_UNITS <= prefixEnd) return [end]
  const shortEnd = Math.min(prefixEnd, rangeEnd + BOOTSTRAP_SHORT_LOOKAHEAD_UNITS)
  return shortEnd < end ? [end, shortEnd] : [end]
}

type StagedBootstrap = NonNullable<ReturnType<typeof bootstrapDocuments.get>>

/**
 * The staged preview cut at `end`: one already parsed that far or further, or exactly that far
 * when `exact` is set. Null when the document was replaced during the parse.
 */
const stageBootstrapPreview = (
  staged: StagedBootstrap,
  request: TreeSitterRangeRequest,
  runtime: Runtime,
  cut: { readonly end: number; readonly exact: boolean },
  context: CancellationContext,
): BootstrapPreview | null => {
  const cached = staged.preview
  if (cached && (cut.exact ? cached.size === cut.end : cached.size >= cut.end)) return cached
  const preview = parseBootstrapPreview(request, staged.source, runtime, cut.end, context)
  if (bootstrapDocuments.get(request.runtimeSessionId) !== staged) {
    disposeCachedSnapshot(preview)
    return null
  }
  if (cached) disposeCachedSnapshot(cached)
  staged.preview = preview
  return preview
}

/**
 * A preview that agrees with the complete tree inside `range`, or null to wait for that tree.
 * Near the end of the prefix a second, shorter cut is tried before waiting.
 */
const settledBootstrapPreview = (
  staged: StagedBootstrap,
  request: TreeSitterRangeRequest,
  runtime: Runtime,
  range: TreeSitterSyntaxRange,
  context: CancellationContext,
): BootstrapPreview | null => {
  const [end, shortEnd] = bootstrapPreviewEnds(staged.source, request.range.endIndex)
  if (end === undefined) return null
  // The transfer boundary is not an end-of-file boundary for recovery checks.
  const sourceLength = staged.source.read.prefixOf ?? staged.source.length
  const preview = stageBootstrapPreview(staged, request, runtime, { end, exact: false }, context)
  if (!preview) return null
  if (!bootstrapPreviewUnsettled(preview, range, sourceLength)) return preview
  if (shortEnd === undefined) return null
  const cut = { end: shortEnd, exact: true }
  const short = stageBootstrapPreview(staged, request, runtime, cut, context)
  if (!short || bootstrapPreviewUnsettled(short, range, sourceLength)) return null
  return short
}

/** Whether the preview may disagree with the complete tree inside `range`. */
const bootstrapPreviewUnsettled = (
  preview: BootstrapPreview,
  range: TreeSitterSyntaxRange,
  sourceLength: number,
): boolean => {
  // Cutting the source almost always leaves an error at the cut, past the requested range.
  // Recovery that reinterprets earlier tokens wraps them in an ERROR node, so with the full
  // lookahead parsed, only an error between the start of the source and the end of the range
  // puts the range in doubt: the range is then what a prefix with nothing wrong up to its end
  // reads, the rule for a first screen that starts at offset zero. An error above a range that
  // starts lower down counts too; it can be the opener of a block comment or string that runs past
  // the cut, whose recovery reads the range as code.
  // Text past the cut can still change how a token in the range reads (an arrow's `=>` after a
  // parameter list longer than the lookahead, a call's `(` after a long run of blank lines), as it
  // could for an error-free prefix; the complete analysis replaces the preview when it lands.
  const lookaheadEnd = Math.min(sourceLength, range.endIndex + BOOTSTRAP_LOOKAHEAD_UNITS)
  const fromStart = { startIndex: 0, endIndex: range.endIndex }
  if (preview.size >= lookaheadEnd)
    return preview.layers.some((layer) => treeRangeHasErrors(layer.tree.rootNode, fromStart))
  // Near the end of the prefix there is less lookahead than that, and recovery in a tree cut that
  // close can reinterpret tokens before its error. Any error then waits for the complete tree.
  return preview.layers.some((layer) => layer.tree.rootNode.hasError)
}

export const disposeBootstrapForLanguage = (languageId: TreeSitterLanguageId): void => {
  for (const [runtimeSessionId, staged] of Array.from(bootstrapDocuments.entries())) {
    const matches =
      staged.languageId === languageId ||
      (staged.preview !== null && snapshotUsesLanguage(staged.preview, languageId)) ||
      (staged.edit !== null &&
        (staged.edit.languageId === languageId ||
          snapshotUsesLanguage(staged.edit.oldDocument, languageId)))
    if (matches) disposeBootstrap(runtimeSessionId)
  }
}

export const queryBootstrapRange = async (
  request: TreeSitterRangeRequest,
  context: CancellationContext,
  themeFlatten: ThemeFlattenContext | undefined,
  assertRuntimeSessionActive: (runtimeSessionId: string) => void,
): Promise<TreeSitterRangeResult | undefined> => {
  const staged = bootstrapDocuments.get(request.runtimeSessionId)
  if (
    !staged ||
    staged.snapshotVersion !== request.snapshotVersion ||
    staged.languageId !== request.languageId ||
    staged.grammarVersion !== currentGrammarReplacementVersion()
  ) {
    return undefined
  }
  // A prefix preserves the grammar's entry state. Distant ranges wait for the complete tree.
  if (request.range.endIndex > TREE_SITTER_BOOTSTRAP_UNITS) return undefined
  const runtime = await ensureRuntime(request.languageId)
  assertRuntimeSessionActive(request.runtimeSessionId)
  assertNotCancelled(context)
  if (bootstrapDocuments.get(request.runtimeSessionId) !== staged) return undefined
  const range = normalizedSyntaxRange(request.range, staged.source.length)
  const releaseRuntime = retainRuntime(runtime)
  let preview: BootstrapPreview | null
  try {
    preview = settledBootstrapPreview(staged, request, runtime, range, context)
  } finally {
    releaseRuntime()
  }
  if (!preview) return undefined
  const assertLive = () => {
    assertNotCancelled(context)
    if (
      bootstrapDocuments.get(request.runtimeSessionId)?.preview !== preview ||
      !preview.source.read.isValid()
    ) {
      throw new RangeSnapshotReleased()
    }
  }
  const queryStart = nowMs()
  const result = await flattenDocumentRange(preview, context, {
    range,
    includeHighlights: request.includeHighlights,
    includeCaptures: request.includeCaptures ?? true,
    theme: themeFlatten,
    assertSnapshotLive: assertLive,
    pacing: {
      isCurrent: () => bootstrapDocuments.get(request.runtimeSessionId)?.preview === preview,
      resumedAt: queryStart,
    },
  })
  assertNotCancelled(context)
  return {
    ...result,
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    range,
    source: sourceTag(staged.source),
    analysis: { kind: 'partial', coveredRange: { startIndex: 0, endIndex: preview.size } },
    folds: [],
    errors: [],
    brackets: [],
    injections: [],
    missingLanguages: preview.missingLanguages,
    statistics: {
      ...resultStatistics(preview, result, context, range),
      bootstrapUnits: preview.size,
    },
    timings: phaseTimings(context),
  }
}

export const applyTextEdit = (
  text: string,
  startIndex: number,
  oldEndIndex: number,
  insertedText: string,
): string => text.slice(0, startIndex) + insertedText + text.slice(oldEndIndex)

export const applyTextEdits = (
  text: string,
  edits: readonly TreeSitterEditRequest['edits'][number][],
): string => {
  let next = text
  const sorted = edits.toSorted((left, right) => right.from - left.from || right.to - left.to)

  for (const edit of sorted) {
    next = applyTextEdit(next, edit.from, edit.to, edit.text)
  }

  return next
}

export function responseTransfers(response: TreeSitterWorkerResponse): Transferable[] {
  if (!response.ok) return []

  const result = response.result
  if (!result) return []
  const transfers: Transferable[] = []
  if ('tokensPacked' in result && result.tokensPacked)
    transfers.push(...packedEditorTokenTransfers(result.tokensPacked))
  if ('records' in result && result.records) transfers.push(result.records.data.buffer)
  return transfers
}
