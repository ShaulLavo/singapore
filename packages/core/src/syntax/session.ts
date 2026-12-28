import { EditorSyntaxAnalysisKind } from './analysisKind'
import { hostRuntime } from '../runtime/hostRuntime'
import { type PortableAbortSignal } from '../runtime/cancellation'
import type { DocumentSessionChange } from '../document/model/documentSession'
import type { DocumentTextSnapshot } from '../document/model/documentTextSnapshot'
import type { PieceTableSnapshot } from '@singapore-editor/textbuffer'
import type { TextEdit } from '../tokens'
import type { EditorTokenInput } from './tokenStore'
import type { DocumentRead } from '../document/analysis/documentDelivery'
import type { DocumentWorkerReadReference } from '../document/analysis/workerReader'
import type { EditorStructuralOperation } from '../document/analysis/operations'
import type { EditorDisposable } from '../runtime/disposables'
import type { EditorTheme } from '../theme'

export type EditorSyntaxLanguageId = string

export type EditorSyntaxCapture = {
  readonly startIndex: number
  readonly endIndex: number
  readonly captureName: string
  readonly languageId?: EditorSyntaxLanguageId
  /** Nonnegative nesting level; deeper injected syntax overrides its parent captures. */
  readonly injectionDepth?: number
}

export type FoldRange = {
  readonly startIndex: number
  readonly endIndex: number
  readonly startLine: number
  readonly endLine: number
  readonly type: string
  readonly languageId?: EditorSyntaxLanguageId
}

export type BracketInfo = {
  readonly index: number
  readonly char: string
  readonly depth: number
}

export type EditorSyntaxError = {
  readonly startIndex: number
  readonly endIndex: number
  readonly message: string
  readonly isMissing: boolean
}

export type EditorSyntaxInjection = {
  readonly parentLanguageId: EditorSyntaxLanguageId
  readonly languageId: EditorSyntaxLanguageId
  readonly startIndex: number
  readonly endIndex: number
}

export type EditorSyntaxRange = {
  readonly startIndex: number
  readonly endIndex: number
}

export type EditorSyntaxSnapshotTag = {
  readonly documentId: string | null
  readonly length: number | null
  readonly version: number
}

export type EditorSyntaxMode = 'full' | 'range' | 'none'

export type EditorSyntaxLanguageConfiguration = {
  readonly includeCaptures: boolean
  readonly includeHighlights: boolean
  readonly languageId: EditorSyntaxLanguageId | null
  readonly mode: EditorSyntaxMode
}

export type EditorSyntaxEditSummary = {
  readonly edits: readonly TextEdit[]
  readonly kind: DocumentSessionChange['kind']
}

export type EditorSyntaxServiceRequest = {
  readonly editSummary: EditorSyntaxEditSummary | null
  readonly language: EditorSyntaxLanguageConfiguration
  readonly requestedRanges: readonly EditorSyntaxRange[]
  readonly snapshot: PieceTableSnapshot
  readonly snapshotTag: EditorSyntaxSnapshotTag
  readonly textSnapshot: DocumentTextSnapshot
}

export { EditorSyntaxAnalysisKind } from './analysisKind'

type EditorSyntaxCancellation = {
  readonly kind: typeof EditorSyntaxAnalysisKind.cancelled
  readonly coveredRange: EditorSyntaxRange
  readonly reason: 'budget' | 'superseded'
  readonly elapsedMs: number
  readonly budgetMs: number
  readonly timings?: readonly { readonly name: string; readonly durationMs: number }[]
}

export type EditorSyntaxAnalysis =
  | {
      readonly kind: typeof EditorSyntaxAnalysisKind.full
      readonly coveredRange: EditorSyntaxRange
    }
  | {
      readonly kind: typeof EditorSyntaxAnalysisKind.partial
      readonly coveredRange: EditorSyntaxRange
      readonly background?: EditorSyntaxCancellation
    }
  | EditorSyntaxCancellation

export type EditorSyntaxInvalidation = {
  readonly baseSnapshotVersion: number
  readonly snapshotVersion: number
  readonly ranges: readonly EditorSyntaxRange[]
}

export type EditorSyntaxProjectionTag = {
  readonly source?: Pick<DocumentWorkerReadReference, 'identity' | 'point'>
  readonly analysis?: EditorSyntaxAnalysis
  readonly invalidation?: EditorSyntaxInvalidation
  readonly language: EditorSyntaxLanguageConfiguration
  readonly requestedRanges: readonly EditorSyntaxRange[]
  readonly snapshot: EditorSyntaxSnapshotTag
}

export type EditorSyntaxDegradedState =
  | {
      readonly kind: 'language-unavailable'
      readonly message?: string
    }
  | {
      readonly kind: 'provider-unavailable'
      readonly message?: string
    }
  | {
      readonly kind: 'range-unavailable'
      readonly message?: string
    }
  | {
      readonly kind: 'request-failed'
      readonly message: string
    }
  | {
      readonly kind: 'optional-phase-failed'
      readonly phase: string
      readonly message: string
    }
  | {
      readonly kind: 'injection-failed'
      readonly phase: string
      readonly message: string
    }

export type EditorSyntaxLinkTarget = {
  readonly start: number
  readonly end: number
  readonly labelStart: number
  readonly labelEnd: number
  readonly url: string
}

export type EditorSyntaxRecords = {
  readonly languageId: EditorSyntaxLanguageId
  readonly data: Uint32Array
  readonly linkTargets?: readonly EditorSyntaxLinkTarget[]
}

export type EditorSyntaxResult = {
  readonly records?: EditorSyntaxRecords
  readonly captures: readonly EditorSyntaxCapture[]
  readonly folds: readonly FoldRange[]
  readonly brackets: readonly BracketInfo[]
  readonly errors: readonly EditorSyntaxError[]
  readonly injections: readonly EditorSyntaxInjection[]
  readonly degraded: EditorSyntaxDegradedState | null
  readonly projection: EditorSyntaxProjectionTag
  /** A provider that builds tokens by hand may return them as objects. */
  readonly tokens: EditorTokenInput
  /** Synchronous color selection key under which tokens were produced; undefined normalizes to null. */
  readonly colorKey?: string | null
  /** Provider chrome paired with these tokens: null clears back to editor palette, undefined leaves chrome unmanaged. */
  readonly theme?: EditorTheme | null
  /** Optional provider-defined theme identifier paired with these tokens and chrome. */
  readonly themeId?: string | null
  /** Optional grammar id used to color these tokens (e.g. a scope-compat dialect pack). */
  readonly highlightGrammarId?: EditorSyntaxLanguageId | null
}

export type EditorSyntaxResultOptions = {
  readonly degraded?: EditorSyntaxDegradedState | null
  readonly language?: Partial<EditorSyntaxLanguageConfiguration>
  readonly requestedRanges?: readonly EditorSyntaxRange[]
  readonly snapshot?: Partial<EditorSyntaxSnapshotTag>
}

export type EditorSyntaxSessionOptions = {
  readonly filename?: string
  readonly languageId: EditorSyntaxLanguageId | null
  readonly includeHighlights?: boolean
  readonly includeCaptures?: boolean
  readonly syntaxMode?: 'full' | 'range'
}

const RUNTIME_SESSION_ID_COUNTER_KEY = Symbol.for('@singapore-editor/core/runtime-session-id')

export function createEditorRuntimeSessionId(): string {
  if (hostRuntime.crypto?.randomUUID) return hostRuntime.crypto.randomUUID()

  const state = globalThis as Record<PropertyKey, unknown>
  const current = state[RUNTIME_SESSION_ID_COUNTER_KEY]
  const id = typeof current === 'number' && Number.isFinite(current) ? current + 1 : 1
  state[RUNTIME_SESSION_ID_COUNTER_KEY] = id
  return `editor-runtime-${id}`
}

export type EditorSyntaxFoldingSupport = 'pending' | 'supported' | 'unsupported'

export type EditorSyntaxSession = {
  readonly foldingSupport: EditorSyntaxFoldingSupport
  refresh(textSnapshot: DocumentTextSnapshot): Promise<EditorSyntaxResult>
  applyChange(change: DocumentSessionChange): Promise<EditorSyntaxResult>
  canQueryRange?(): boolean
  queryRange?(range: EditorSyntaxRange): Promise<EditorSyntaxResult>
  queryStructuralRange?(
    range: EditorSyntaxRange,
    signal?: PortableAbortSignal,
  ): Promise<EditorSyntaxResult>
  colorKey?(): string | null
  recolorFull?(signal?: PortableAbortSignal): Promise<EditorSyntaxResult>
  onDidChangeTheme?(listener: () => void): (() => void) | void
  getResult(): EditorSyntaxResult
  getTokens(): EditorTokenInput
  getSnapshotVersion(): number
  dispose(): void
}

export type EditorSyntaxRuntime = Omit<
  EditorSyntaxSession,
  'refresh' | 'applyChange' | 'queryRange'
> & {
  subscribeResults?(listener: (read: DocumentRead, result: EditorSyntaxResult) => void): () => void
  analyze(read: DocumentRead, signal: PortableAbortSignal): Promise<EditorSyntaxResult>
  queryRange?(range: EditorSyntaxRange, signal: PortableAbortSignal): Promise<EditorSyntaxResult>
}

export type EditorSyntaxProvider = {
  readonly operation: EditorStructuralOperation
  /** Answer from registered languages alone. Omit this when support can only be known after loading. */
  supportsLanguage?(languageId: EditorSyntaxLanguageId, filename?: string): boolean
  /** Optional preparation before an owned text buffer is built. Never gates opening or publishes results. */
  prepareLanguage?(languageId: EditorSyntaxLanguageId, filename?: string): Promise<void>
  /** Signals that borrowers should acquire the provider's current operation. */
  onDidChangeOperation?(listener: () => void): EditorDisposable
  colorKey?(): string | null
  themeId?(): string | null
  loadTheme?(signal?: PortableAbortSignal): Promise<EditorTheme | null | undefined>
  onDidChangeTheme?(listener: () => void): EditorDisposable
}

export const createEditorSyntaxSession = (): EditorSyntaxSession => createEmptySyntaxSession()

export const createEmptySyntaxSession = (): EditorSyntaxSession => ({
  foldingSupport: 'unsupported',
  refresh: async () => createEmptySyntaxResult(),
  applyChange: async () => createEmptySyntaxResult(),
  getResult: () => createEmptySyntaxResult(),
  getTokens: () => [],
  getSnapshotVersion: () => 0,
  dispose: () => undefined,
})

export const createSyntaxSnapshotTag = (
  snapshot: Partial<EditorSyntaxSnapshotTag> = {},
): EditorSyntaxSnapshotTag => ({
  documentId: snapshot.documentId ?? null,
  length: snapshot.length ?? null,
  version: snapshot.version ?? 0,
})

export const createSyntaxLanguageConfiguration = (
  language: Partial<EditorSyntaxLanguageConfiguration> = {},
): EditorSyntaxLanguageConfiguration => ({
  includeCaptures: language.includeCaptures ?? false,
  includeHighlights: language.includeHighlights ?? false,
  languageId: language.languageId ?? null,
  mode: language.mode ?? 'none',
})

export const createSyntaxProjectionTag = (
  options: EditorSyntaxResultOptions = {},
): EditorSyntaxProjectionTag => ({
  language: createSyntaxLanguageConfiguration(options.language),
  requestedRanges: options.requestedRanges ?? [],
  snapshot: createSyntaxSnapshotTag(options.snapshot),
})

export const createEmptySyntaxResult = (
  options: EditorSyntaxResultOptions = {},
): EditorSyntaxResult => ({
  captures: [],
  degraded: options.degraded ?? null,
  folds: [],
  brackets: [],
  errors: [],
  injections: [],
  projection: createSyntaxProjectionTag(options),
  tokens: [],
})

export function syntaxResultCoversRange(
  result: EditorSyntaxResult,
  range?: EditorSyntaxRange | null,
): boolean {
  const analysis = result.projection.analysis
  if (
    analysis?.kind === EditorSyntaxAnalysisKind.cancelled ||
    result.degraded?.kind === 'range-unavailable'
  )
    return false
  if (!range || !analysis) return true
  return (
    analysis.coveredRange.startIndex <= range.startIndex &&
    analysis.coveredRange.endIndex >= range.endIndex
  )
}

export function isTerminalIncompleteSyntaxResult(result: EditorSyntaxResult): boolean {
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

export const isEditorSyntaxLanguage = (
  languageId: string | null | undefined,
): languageId is EditorSyntaxLanguageId => {
  if (!languageId) return false
  return languageId.trim().length > 0
}

/**
 * The languages covering an offset, innermost first, ending with the host language.
 *
 * A chain rather than a single answer because a grammar the parser injects is not always a language
 * anything downstream has rules for: markdown's inline layer is a grammar of its own with no comments
 * and no brackets, and answering it alone would trade the host's rules for nothing. Callers walk
 * outward until a layer can answer them.
 *
 * The narrowest span comes first because injected spans nest — a fenced block holding a template
 * literal — and an enclosing span is that same offset's outer layer, which is the order the walk
 * wants. Spans end where the host resumes, so the end is exclusive.
 */
export const injectedLanguageIdsAtOffset = (
  injections: readonly EditorSyntaxInjection[],
  offset: number,
  hostLanguageId: EditorSyntaxLanguageId | null,
): readonly EditorSyntaxLanguageId[] => {
  const containing = injections.filter(
    (injection) => offset >= injection.startIndex && offset < injection.endIndex,
  )
  containing.sort(
    (left, right) => left.endIndex - left.startIndex - (right.endIndex - right.startIndex),
  )
  const covering = containing.map((injection) => injection.languageId)

  return hostLanguageId ? covering.concat([hostLanguageId]) : covering
}
