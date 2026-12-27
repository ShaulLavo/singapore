import { ParseResultMode, ParseAckStatus } from './treeSitter/types'
import {
  EditorSyntaxAnalysisKind,
  type TextEdit,
  type TextReadSnapshot,
  type EditorSyntaxDegradedState,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorSyntaxFoldingSupport,
  treeSitterCapturesToEditorTokens,
  EditorTokenStore,
} from '@singapore-editor/core'
import type {
  DocumentContributionSource,
  DocumentRead,
  DocumentWorkerReadReference,
} from '@singapore-editor/core/internals'
import { createTreeSitterInputEdits } from './treeSitter/edits'
import {
  ThemeFormat,
  type TreeSitterColorSnapshot,
  type TreeSitterSessionThemeController,
} from './treeSitter/themeController'
import type {
  TreeSitterDegradedState,
  TreeSitterLanguageId,
  TreeSitterParseAckResult,
  TreeSitterParseResult,
  TreeSitterRequestTheme,
} from './treeSitter/types'
import type { TreeSitterLanguageResolver } from './treeSitter/registry'
import type {
  TreeSitterBackend,
  TreeSitterBackendEditPayload,
  TreeSitterEditPayload,
} from './treeSitter/workerClient'

export type TreeSitterSyntaxSessionOptions = {
  readonly documentId: string
  readonly runtimeSessionId?: string
  readonly languageId: TreeSitterLanguageId
  readonly packLanguageId?: string
  readonly languageResolver?: TreeSitterLanguageResolver
  readonly foldingSupport?: Exclude<EditorSyntaxFoldingSupport, 'pending'>
  readonly includeHighlights?: boolean
  readonly includeCaptures?: boolean
  readonly syntaxMode?: 'full' | 'range'
  readonly source: DocumentContributionSource
  readonly initialRead: DocumentRead
  readonly backend?: TreeSitterBackend
  readonly themeController?: TreeSitterSessionThemeController
  /** Called once, after the session's first parse answers. */
  readonly onFirstParse?: () => void
  readonly onDispose?: () => void
}

export type PendingRecovery = {
  readonly read: DocumentRead
  readonly analysisVersion: number
  readonly resultMode: ParseResultMode
  readonly themeKey: string | null
  readonly generation: number | null
  readonly controller: AbortController
  holders: number
  readonly promise: Promise<TreeSitterParseResult | TreeSitterParseAckResult | null>
}

export type RecoveryThemeOptions = {
  readonly colorSnapshot: TreeSitterColorSnapshot | null
  readonly requestTheme: TreeSitterRequestTheme | undefined
}

export type AppliedThemeMetadata = {
  readonly colorKey?: string | null
  readonly theme?: EditorSyntaxResult['theme']
  readonly themeId?: string | null
}

// Yields one macrotask through a posted message without hitting browsers' 4 ms nested timer clamp.
const pendingMacrotaskYields: (() => void)[] = []
let macrotaskYieldChannel: MessageChannel | null = null
export const yieldMacrotask = (): Promise<void> =>
  new Promise((resolve) => {
    if (!macrotaskYieldChannel) {
      macrotaskYieldChannel = new MessageChannel()
      macrotaskYieldChannel.port1.onmessage = () => pendingMacrotaskYields.shift()?.()
      ;(macrotaskYieldChannel.port1 as { unref?: () => void }).unref?.()
      ;(macrotaskYieldChannel.port2 as { unref?: () => void }).unref?.()
    }
    pendingMacrotaskYields.push(resolve)
    macrotaskYieldChannel.port2.postMessage(null)
  })

type TreeSitterBaseEditPayloadOptions = {
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly languageId: TreeSitterLanguageId
  readonly previousSnapshotVersion: number
  readonly snapshotVersion: number
  readonly previousRead: TextReadSnapshot
  readonly source: DocumentWorkerReadReference
  readonly edits: readonly TextEdit[]
  readonly includeHighlights?: boolean
  readonly includeCaptures?: boolean
  readonly theme?: TreeSitterRequestTheme
  readonly invalidationPolicy?: 'narrow' | 'all'
}

type TreeSitterEditPayloadOptions = TreeSitterBaseEditPayloadOptions & {
  readonly resultMode?: typeof ParseResultMode.full
}

type TreeSitterParseOnlyEditPayloadOptions = TreeSitterBaseEditPayloadOptions & {
  readonly resultMode: typeof ParseResultMode.parseOnly
}

export function createTreeSitterEditPayload(
  options: TreeSitterParseOnlyEditPayloadOptions,
): TreeSitterBackendEditPayload | null
export function createTreeSitterEditPayload(
  options: TreeSitterEditPayloadOptions,
): TreeSitterEditPayload | null
export function createTreeSitterEditPayload(
  options: TreeSitterEditPayloadOptions | TreeSitterParseOnlyEditPayloadOptions,
): TreeSitterBackendEditPayload | null {
  if (options.edits.length === 0) return null

  return {
    documentId: options.documentId,
    runtimeSessionId: options.runtimeSessionId,
    previousSnapshotVersion: options.previousSnapshotVersion,
    snapshotVersion: options.snapshotVersion,
    languageId: options.languageId,
    includeHighlights: options.includeHighlights ?? true,
    includeCaptures: options.includeCaptures,
    theme: options.resultMode === ParseResultMode.parseOnly ? undefined : options.theme,
    invalidationPolicy: options.invalidationPolicy,
    resultMode: options.resultMode,
    source: options.source,
    edits: options.edits,
    inputEdits: createTreeSitterInputEdits(options.previousRead, options.edits),
  }
}

export type TreeSitterSyntaxResultContext = {
  readonly bindPresentation?: (data: Uint32Array) => void
  readonly includeCaptures: boolean
  readonly includeHighlights: boolean
  readonly mode: 'full' | 'range'
  readonly requestedRanges: readonly EditorSyntaxRange[]
  readonly snapshotLength: number
}

export const treeSitterParseResultToEditorSyntaxResult = (
  result: TreeSitterParseResult,
  context: TreeSitterSyntaxResultContext,
  themeMeta?: AppliedThemeMetadata,
): EditorSyntaxResult => {
  if (result.records?.languageId === 'markdown') context.bindPresentation?.(result.records.data)
  recordParseResultPayload(result)
  return treeSitterParseResultToEditorSyntaxResultInner(result, context, themeMeta)
}

const treeSitterParseResultToEditorSyntaxResultInner = (
  result: TreeSitterParseResult,
  context: TreeSitterSyntaxResultContext,
  themeMeta?: AppliedThemeMetadata,
): EditorSyntaxResult => ({
  captures: result.captures,
  records: result.records,
  degraded: treeSitterDegradedStateToEditorSyntaxState(result.degraded),
  folds: result.folds,
  brackets: result.brackets,
  errors: result.errors,
  injections: result.injections,
  colorKey: themeMeta?.colorKey,
  theme: themeMeta?.theme,
  themeId: themeMeta?.themeId,
  highlightGrammarId: result.grammarId ?? null,
  projection: {
    source: result.source,
    analysis: result.analysis ?? {
      kind: EditorSyntaxAnalysisKind.full,
      coveredRange: { startIndex: 0, endIndex: context.snapshotLength },
    },
    language: {
      includeCaptures: context.includeCaptures,
      includeHighlights: context.includeHighlights,
      languageId: result.languageId,
      mode: context.mode,
    },
    requestedRanges: context.requestedRanges,
    snapshot: {
      documentId: result.documentId,
      length: context.snapshotLength,
      version: result.snapshotVersion,
    },
  },
  tokens: resultTokens(result),
})

function resultTokens(result: TreeSitterParseResult): EditorTokenStore {
  if (result.tokensPacked) return EditorTokenStore.fromPacked(result.tokensPacked)
  return EditorTokenStore.fromTokens(
    result.tokens ?? treeSitterCapturesToEditorTokens(result.captures),
  )
}

function recordParseResultPayload(result: TreeSitterParseResult): void {
  const sink = (
    globalThis as {
      __EDITOR_PERFORMANCE_DIAGNOSTICS__?: {
        enabled: boolean
        record(diagnostic: { name: string; detail?: Record<string, unknown> }): void
      } | null
    }
  ).__EDITOR_PERFORMANCE_DIAGNOSTICS__
  if (!sink?.enabled) return

  sink.record({
    name: 'treeSitter.parseResult.payload',
    detail: {
      captures: result.captures.length,
      tokens: result.tokens?.length ?? result.tokensPacked?.starts.length ?? -1,
      folds: result.folds.length,
      brackets: result.brackets.length,
      errors: result.errors.length,
      injections: result.injections.length,
    },
  })
}

export const treeSitterDegradedStateToEditorSyntaxState = (
  degraded: readonly TreeSitterDegradedState[] | undefined,
): EditorSyntaxDegradedState | null => {
  const first = degraded?.[0]
  if (!first) return null

  return {
    kind: first.kind,
    phase: first.phase,
    message:
      degraded.length === 1
        ? first.message
        : `${first.message} (${degraded.length} Tree-sitter phases degraded)`,
  }
}

export const isTreeSitterParseAckResult = (
  result: TreeSitterParseResult | TreeSitterParseAckResult,
): result is TreeSitterParseAckResult =>
  'status' in result &&
  (result.status === ParseAckStatus.parsed || result.status === ParseAckStatus.cancelled)

export const isCancelledWorkerReply = (
  result: TreeSitterParseResult | TreeSitterParseAckResult,
): boolean =>
  ('status' in result && result.status === ParseAckStatus.cancelled) ||
  result.analysis?.kind === EditorSyntaxAnalysisKind.cancelled

export const sameSyntaxRange = (left: EditorSyntaxRange, right: EditorSyntaxRange): boolean =>
  left.startIndex === right.startIndex && left.endIndex === right.endIndex

export const isTerminalIncompleteSyntaxResult = (result: EditorSyntaxResult): boolean => {
  const analysis = result.projection.analysis
  if (analysis?.kind === EditorSyntaxAnalysisKind.cancelled) return true
  if (analysis?.kind === EditorSyntaxAnalysisKind.partial) {
    return (
      analysis.background?.kind === EditorSyntaxAnalysisKind.cancelled ||
      result.degraded?.kind === 'request-failed'
    )
  }
  return false
}

export const resolveThemeMetadataForResult = (
  themeController: TreeSitterSessionThemeController | undefined,
  colorSnapshot: TreeSitterColorSnapshot | null,
  result: TreeSitterParseResult,
  themedRequest: boolean,
): AppliedThemeMetadata | undefined => {
  if (!colorSnapshot) return undefined
  if (themedRequest && result.colorReceipt?.status === 'failed') {
    return { colorKey: null, theme: null, themeId: null }
  }
  if (themeController && themeController.colorKey() !== colorSnapshot.colorKey) {
    return { colorKey: null, theme: undefined, themeId: null }
  }
  if (colorSnapshot.format === ThemeFormat.editor) {
    return { colorKey: colorSnapshot.colorKey, theme: null, themeId: null }
  }
  if (!themedRequest) {
    return { colorKey: null, theme: undefined, themeId: null }
  }
  return {
    colorKey: colorSnapshot.colorKey,
    theme: result.theme ?? null,
    themeId: colorSnapshot.themeId,
  }
}
