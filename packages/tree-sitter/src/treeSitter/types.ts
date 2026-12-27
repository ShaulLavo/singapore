import type {
  TextEdit,
  EditorTheme,
  VscodeTheme,
  EditorToken,
  PackedEditorTokens,
  EditorSyntaxAnalysis,
} from '@singapore-editor/core'

import type {
  TreeSitterLanguageDescriptor,
  TreeSitterLanguageId,
  TreeSitterLanguageScope,
} from './registry'
import type {
  DocumentWorkerReadReference,
  DocumentWorkerSourceCommand,
  DocumentWorkerSourceResult,
  EditorSyntaxRecords,
} from '@singapore-editor/core/internals'

export type { TreeSitterLanguageId } from './registry'

export const MarkdownLanguage = { markdown: 'markdown', mdx: 'mdx' } as const

export const ParseResultMode = {
  full: 'full',
  parseOnly: 'parseOnly',
  bootstrap: 'bootstrap',
} as const
export type ParseResultMode = (typeof ParseResultMode)[keyof typeof ParseResultMode]

export const ParseAckStatus = { parsed: 'parsed', cancelled: 'cancelled' } as const

export const ReviewRequest = {
  mergeUnit: 'mergeUnit',
  mergeUnits: 'mergeUnits',
  reviewBatch: 'reviewBatch',
  projectMergeUnits: 'projectMergeUnits',
} as const

export type TreeSitterCapture = {
  readonly startIndex: number
  readonly endIndex: number
  readonly captureName: string
  readonly languageId?: TreeSitterLanguageId
  readonly injectionDepth?: number
}

export type FoldRange = {
  readonly startIndex: number
  readonly endIndex: number
  readonly startLine: number
  readonly endLine: number
  readonly type: string
  readonly languageId?: TreeSitterLanguageId
}

export type BracketInfo = {
  readonly index: number
  readonly char: string
  readonly depth: number
}

export type TreeSitterError = {
  readonly startIndex: number
  readonly endIndex: number
  readonly message: string
  readonly isMissing: boolean
}

export type TreeSitterPoint = {
  readonly row: number
  readonly column: number
}

export type TreeSitterInputEdit = {
  readonly startIndex: number
  readonly oldEndIndex: number
  readonly newEndIndex: number
  readonly startPosition: TreeSitterPoint
  readonly oldEndPosition: TreeSitterPoint
  readonly newEndPosition: TreeSitterPoint
}

export type TreeSitterInjectionInfo = {
  readonly parentLanguageId: TreeSitterLanguageId
  readonly languageId: TreeSitterLanguageId
  readonly startIndex: number
  readonly endIndex: number
}

type TreeSitterTimingMeasurement = {
  readonly name: string
  readonly durationMs: number
}

export type TreeSitterDegradedState = {
  readonly kind: 'optional-phase-failed' | 'injection-failed'
  readonly phase: string
  readonly message: string
}

export type TreeSitterRequestTheme = {
  /** Content-derived 128-bit digest from computeVscodeThemeRevision(). */
  readonly themeRevision: string
  /** Diagnostic/stress label only; never used as cache identity. */
  readonly themeName?: string
  /** Sent on first use per workerGeneration and on missing-theme retry. */
  readonly themeRegistration?: VscodeTheme
  readonly packLanguageId?: string
  readonly maxLineLength: number
}

export type TreeSitterColorReceipt = {
  readonly themeRevision: string
  readonly status: 'colored' | 'empty' | 'failed'
  readonly error?: string
}

export type TreeSitterMissingThemeResult = {
  readonly status: 'missing-theme'
  readonly missingTheme: string
}

export type TreeSitterParseResult = {
  readonly source?: Pick<DocumentWorkerReadReference, 'identity' | 'point'>
  readonly analysis?: EditorSyntaxAnalysis
  readonly documentId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly grammarId?: string
  readonly captures: readonly TreeSitterCapture[]
  readonly records?: EditorSyntaxRecords
  readonly folds: readonly FoldRange[]
  readonly brackets: readonly BracketInfo[]
  readonly errors: readonly TreeSitterError[]
  readonly injections: readonly TreeSitterInjectionInfo[]
  readonly degraded?: readonly TreeSitterDegradedState[]
  readonly tokens?: readonly EditorToken[]
  readonly tokensPacked?: PackedEditorTokens
  readonly theme?: EditorTheme | null
  readonly untokenizedLines?: number
  readonly colorReceipt?: TreeSitterColorReceipt
  readonly statistics?: Readonly<Record<string, number>>
  readonly missingLanguages?: readonly string[]
  readonly timings: readonly TreeSitterTimingMeasurement[]
}

export type TreeSitterSyntaxRange = {
  readonly startIndex: number
  readonly endIndex: number
}

export type TreeSitterParseInvalidation =
  | { readonly kind: 'all' }
  | {
      readonly kind: 'ranges'
      readonly baseSnapshotVersion: number
      readonly ranges: readonly TreeSitterSyntaxRange[]
    }

export type TreeSitterParseAckResult = {
  readonly source?: Pick<DocumentWorkerReadReference, 'identity' | 'point'>
  readonly documentId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly changedRanges: readonly TreeSitterSyntaxRange[]
  readonly invalidation?: TreeSitterParseInvalidation
  readonly degraded?: readonly TreeSitterDegradedState[]
  readonly statistics?: Readonly<Record<string, number>>
  readonly missingLanguages?: readonly string[]
  readonly timings: readonly TreeSitterTimingMeasurement[]
} & (
  | {
      readonly status: typeof ParseAckStatus.parsed
      readonly analysis?: Exclude<EditorSyntaxAnalysis, { kind: 'cancelled' }>
    }
  | {
      readonly status: typeof ParseAckStatus.cancelled
      readonly analysis: Extract<EditorSyntaxAnalysis, { kind: 'cancelled' }>
    }
)

export type TreeSitterMergeUnit = TreeSitterSyntaxRange & {
  readonly source: 'syntax' | 'line'
  readonly hasErrors?: boolean
  readonly contentKey?: string
  readonly type: string
  readonly signature: string | null
  readonly parent:
    | (TreeSitterSyntaxRange & {
        readonly type: string
        readonly commutative: boolean
      })
    | null
}

export type TreeSitterMergeUnitRequest = {
  readonly type: typeof ReviewRequest.mergeUnit
  readonly selection?: 'enclosing' | 'touching'
  readonly analysis?: true
  readonly contentKey?: true
  readonly cancellationBuffer?: SharedArrayBuffer
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly range: TreeSitterSyntaxRange
}

export type TreeSitterMergeUnitResult = {
  readonly documentId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
} & (
  | {
      readonly status: 'ok'
      readonly unit: TreeSitterMergeUnit
      readonly units?: readonly TreeSitterMergeUnit[]
    }
  | { readonly status: 'stale' | 'cancelled'; readonly unit: null }
)

export type TreeSitterReviewBatchRequest = {
  readonly type: typeof ReviewRequest.reviewBatch
  readonly cancellationBuffer?: SharedArrayBuffer
  readonly runtimeSessionId: string
  readonly queries: readonly (
    | (Omit<TreeSitterMergeUnitRequest, 'type' | 'range'> & {
        readonly type: typeof ReviewRequest.mergeUnits
        readonly ranges: readonly TreeSitterSyntaxRange[]
      })
    | TreeSitterProjectedMergeUnitsRequest
  )[]
}

export type TreeSitterReviewBatchResult = {
  readonly results: readonly TreeSitterProjectedMergeUnitsResult[]
}

export type TreeSitterProjectedMergeUnitsRequest = {
  readonly type: typeof ReviewRequest.projectMergeUnits
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly baseSnapshotVersion: number
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly source: DocumentWorkerReadReference
  readonly inputEdits: readonly TreeSitterInputEdit[]
  readonly ranges: readonly TreeSitterSyntaxRange[]
  readonly analysis?: true
  readonly contentKey?: true
  readonly selection?: 'enclosing' | 'touching'
  readonly cancellationBuffer?: SharedArrayBuffer
}

export type TreeSitterProjectedMergeUnitsResult = {
  readonly documentId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
} & (
  | {
      readonly status: 'ok'
      readonly units: readonly (readonly (TreeSitterMergeUnit & {
        readonly languageId: TreeSitterLanguageId
      })[])[]
    }
  | { readonly status: 'stale' | 'cancelled'; readonly units: readonly [] }
)

export type TreeSitterRangeResult = TreeSitterParseResult & {
  readonly range: TreeSitterSyntaxRange
}

type TreeSitterInitRequest = {
  readonly type: 'init'
}

type TreeSitterRegisterLanguagesRequest = {
  readonly type: 'registerLanguages'
  readonly languages: readonly TreeSitterLanguageDescriptor[]
}

type TreeSitterWarmLanguagesRequest = {
  readonly type: 'warmLanguages'
  readonly languageIds: readonly TreeSitterLanguageId[]
}

export type TreeSitterHighlightSliceRequest = {
  readonly type: 'highlightSlice'
  readonly sliceLanguageId: number
  readonly text: string
  readonly cancellationBuffer?: SharedArrayBuffer
}

export type TreeSitterPrepareSliceLanguageRequest = {
  readonly type: 'prepareSliceLanguage'
  readonly sliceLanguageId: number
  readonly descriptor: TreeSitterLanguageDescriptor
}

export type TreeSitterPrepareSliceLanguageResult = {
  readonly slicePreparation: 'ready' | 'unsupported-query'
}

type TreeSitterDisposeSliceLanguageRequest = {
  readonly type: 'disposeSliceLanguage'
  readonly sliceLanguageId: number
}

export type TreeSitterSliceTimings = {
  readonly parseMs: number
  readonly queryMs: number
  readonly workerMs: number
}

export type TreeSitterHighlightSliceResult =
  | {
      readonly sliceStatus: 'highlighted'
      readonly tokensPacked: PackedEditorTokens
      readonly timings: TreeSitterSliceTimings
    }
  | { readonly sliceStatus: 'unsupported-language' | 'over-budget' | 'unavailable' }

export type TreeSitterParseRequest = {
  readonly type: 'parse'
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  /** Scoped parses report missing grammars by canonical id. */
  readonly languageScope?: TreeSitterLanguageScope
  readonly includeHighlights: boolean
  readonly includeCaptures?: boolean
  readonly resultMode?: ParseResultMode
  /** Full mode with includeHighlights: true only. */
  readonly theme?: TreeSitterRequestTheme
  /** Immutable snapshots need no background warm-up for a later edit. */
  readonly readOnly?: boolean
  readonly source: DocumentWorkerReadReference
  readonly generation: number
  readonly cancellationBuffer?: SharedArrayBuffer
}

export type TreeSitterEditRequest = {
  readonly type: 'edit'
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly previousSnapshotVersion: number
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly includeHighlights: boolean
  readonly includeCaptures?: boolean
  readonly resultMode?: typeof ParseResultMode.full | typeof ParseResultMode.parseOnly
  readonly invalidationPolicy?: 'narrow' | 'all'
  /** Full mode with includeHighlights: true only. */
  readonly theme?: TreeSitterRequestTheme
  readonly source: DocumentWorkerReadReference
  readonly edits: readonly TextEdit[]
  readonly inputEdits: readonly TreeSitterInputEdit[]
  readonly generation: number
  readonly cancellationBuffer?: SharedArrayBuffer
}

export type TreeSitterRangeRequest = {
  readonly type: 'queryRange'
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly includeHighlights: boolean
  readonly includeCaptures?: boolean
  /** Present when includeHighlights: true under an active VS Code theme. */
  readonly theme?: TreeSitterRequestTheme
  readonly range: TreeSitterSyntaxRange
  readonly generation: number
  readonly cancellationBuffer?: SharedArrayBuffer
}

export type TreeSitterSelectionRange = {
  readonly startIndex: number
  readonly endIndex: number
}

type TreeSitterSelectionAction = 'selectToken' | 'expand'

export type TreeSitterSelectionRequest = {
  readonly type: 'selection'
  readonly documentId: string
  readonly runtimeSessionId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly action: TreeSitterSelectionAction
  readonly ranges: readonly TreeSitterSelectionRange[]
}

export type TreeSitterSelectionResult = {
  readonly documentId: string
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  readonly status: 'ok' | 'stale'
  readonly ranges: readonly TreeSitterSelectionRange[]
}

type TreeSitterDisposeDocumentRequest = {
  readonly type: 'disposeDocument'
  readonly runtimeSessionId: string
}

/**
 * Tells the worker a session is closing, ahead of `disposeDocument`, which waits for the session's
 * requests to settle. A page without shared memory has no other way to stop one that is running.
 */
type TreeSitterCloseRuntimeSessionRequest = {
  readonly type: 'closeRuntimeSession'
  readonly runtimeSessionId: string
}

/**
 * Stops one parse, edit or range query at its next cancellation check without
 * advancing the snapshot version or interrupting other requests for the document.
 */
type TreeSitterSupersedeDocumentRequest = {
  readonly type: 'supersedeDocument'
  readonly runtimeSessionId: string
  readonly requestId: number
}

type TreeSitterRuntimeBarrierRequest = {
  readonly type: 'runtimeBarrier'
  readonly runtimeSessionId: string
}

type TreeSitterIdleFenceRequest = {
  readonly type: 'idleFence'
  readonly includeRetention?: true
}

type TreeSitterDisposeRequest = {
  readonly type: 'dispose'
}

export type SourcePart = {
  readonly type: 'sourcePart'
  readonly command: Extract<DocumentWorkerSourceCommand, { kind: 'reset' }>
  readonly offset: number
  readonly total: number
}

export type TreeSitterWorkerRequestPayload =
  | SourcePart
  | import('../markdownPresentation').PresentationRequest
  | { readonly type: 'source'; readonly command: DocumentWorkerSourceCommand }
  | TreeSitterInitRequest
  | TreeSitterRegisterLanguagesRequest
  | TreeSitterWarmLanguagesRequest
  | TreeSitterPrepareSliceLanguageRequest
  | TreeSitterHighlightSliceRequest
  | TreeSitterDisposeSliceLanguageRequest
  | TreeSitterParseRequest
  | TreeSitterEditRequest
  | TreeSitterRangeRequest
  | TreeSitterSelectionRequest
  | TreeSitterMergeUnitRequest
  | TreeSitterProjectedMergeUnitsRequest
  | TreeSitterReviewBatchRequest
  | TreeSitterDisposeDocumentRequest
  | TreeSitterCloseRuntimeSessionRequest
  | TreeSitterSupersedeDocumentRequest
  | TreeSitterRuntimeBarrierRequest
  | TreeSitterIdleFenceRequest
  | TreeSitterDisposeRequest

export type TreeSitterWorkerResult =
  | { readonly stagedUnits: number }
  | import('../markdownPresentation').MarkdownPresentation
  | DocumentWorkerSourceResult
  | TreeSitterParseResult
  | TreeSitterParseAckResult
  | TreeSitterRangeResult
  | TreeSitterMissingThemeResult
  | TreeSitterSelectionResult
  | TreeSitterMergeUnitResult
  | TreeSitterProjectedMergeUnitsResult
  | TreeSitterReviewBatchResult
  | TreeSitterHighlightSliceResult
  | TreeSitterPrepareSliceLanguageResult
  | { readonly retention: TreeSitterWorkerRetentionSnapshot }
  | undefined

export type TreeSitterWorkerRetentionSnapshot = {
  readonly documentCount: number
  readonly snapshotCount: number
  /** Projection dependencies visited while disposing cached highlighting snapshots. */
  readonly projectionCleanupVisits: number
  /** Unique generic layer Tree objects. Markdown internal trees are unavailable. */
  readonly treeCount: number
  readonly markdownDocumentEntries: number
  readonly markdownDocumentCount: number
  readonly injectedMarkdownDocumentCount: number
  readonly documents: readonly {
    readonly runtimeSessionId: string
    readonly snapshots: readonly {
      readonly snapshotVersion: number
      readonly languageId: TreeSitterLanguageId
      /** Logical UTF-16 length of this snapshot. */
      readonly sourceUnits: number
      readonly layerCount: number
      readonly treeCount: number
      readonly markdownDocumentCount: number
    }[]
  }[]
  /** Shared compiled scope-compat packs and themes. */
  readonly highlight: {
    readonly packCount: number
    readonly themeCount: number
  }
  readonly source: {
    readonly documentCount: number
    readonly readCount: number
    readonly pinCount: number
    /** Logical UTF-16 units reachable from unique immutable source snapshots. */
    readonly sourceUnits: number
  }
  readonly shared: {
    readonly registeredLanguages: number
    readonly wasmMemory:
      | { readonly kind: 'uninitialized' }
      | {
          readonly kind: 'committed'
          /** Current shared Tree-sitter/Markdown linear-memory backing, including allocator capacity. */
          readonly bytes: number
          /** WebAssembly pages of 65,536 bytes. */
          readonly pages: number
        }
    /** Includes failed runtime promises retained by the worker. */
    readonly runtimeEntries: number
    readonly runtimeCount: number
    readonly parserCount: number
    readonly languageCount: number
    readonly queryCount: number
    readonly sliceLanguageCount: number
    readonly sliceGrammarCount: number
    readonly runtimes: readonly {
      readonly languageId: TreeSitterLanguageId
      readonly highlightQueryCount: number
      readonly foldQueryCount: number
      readonly injectionQueryCount: number
      readonly mergeUnitQueryCount: number
    }[]
  }
  readonly unmeasuredResources: readonly (
    | 'markdown-parser-language-query-handles'
    | 'markdown-tree-handles'
  )[]
  readonly unmeasuredBytes: readonly (
    | 'javascript-objects'
    | 'source-strings'
    | 'grammars-parsers-queries'
    | 'trees'
    | 'markdown-documents'
    | 'worker-heap'
    | 'wasm-committed'
    | 'wasm-allocator-live'
  )[]
}

export type TreeSitterWorkerRequest = {
  readonly id: number
  readonly payload: TreeSitterWorkerRequestPayload
}

export type TreeSitterWorkerResponse =
  | {
      readonly id: number
      readonly ok: true
      readonly result?: TreeSitterWorkerResult
    }
  | {
      readonly id: number
      readonly ok: false
      readonly error: string
    }
