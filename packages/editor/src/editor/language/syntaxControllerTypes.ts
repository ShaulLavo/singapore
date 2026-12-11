import type {
  DocumentSessionChange,
  DocumentTextSnapshot,
  EditorSyntaxCapture,
  EditorSyntaxRange,
  EditorSyntaxResult,
  EditorSyntaxLanguageId,
  FoldRange,
  EditorWorkScheduler,
  EditorHighlighterProvider,
  EditorHighlightResult,
  EditorSyntaxProvider,
  EditorTheme,
  PortableAbortSignal,
  TextOffsetRange,
} from '@singapore-editor/core'
import type { PieceTableSnapshot } from '@singapore-editor/textbuffer'
import type {
  EditorRetainedHighlighterSession,
  EditorRetainedSyntaxSession,
} from '@singapore-editor/core/internals'
import type {
  SyntaxDocumentContext,
  SyntaxPublication,
  SyntaxPublicationOptions,
} from './syntaxPublication'
import type { CachedSyntaxRangeEntry } from './syntaxRangeCache'

export type EditorPreparedTagValue = string | number | boolean | null
/** Whether a document parses whole or only the ranges in view. */
export const EditorSyntaxMode = { full: 'full', range: 'range' } as const
export type EditorSyntaxMode = (typeof EditorSyntaxMode)[keyof typeof EditorSyntaxMode]

export type EditorPreparedTabSizePolicy = 'detect-indentation' | 'fixed'

export type EditorPreparedStructuralConfiguration = {
  readonly includeCaptures: boolean
  readonly includeHighlights: boolean
  readonly syntaxMode: EditorSyntaxMode
}

export type EditorPreparedStructuralBorrow = {
  readonly family: 'structural'
  readonly runtimeSessionId: string
  readonly provider: EditorSyntaxProvider
  readonly configuration: EditorPreparedStructuralConfiguration
  readonly configurationTag: readonly EditorPreparedTagValue[]
  readonly range: EditorSyntaxRange
  readonly session: EditorRetainedSyntaxSession
  readonly result: Promise<EditorSyntaxResult>
  readonly readyResult: EditorSyntaxResult | null
  dispose(): void
}

export type EditorPreparedHighlighterBorrow = {
  readonly family: 'highlighter'
  readonly runtimeSessionId: string
  readonly provider: EditorHighlighterProvider
  readonly configurationTag: readonly EditorPreparedTagValue[]
  readonly range: 'full'
  readonly session: EditorRetainedHighlighterSession
  readonly result: Promise<EditorHighlightResult>
  readonly readyResult: EditorHighlightResult | null
  dispose(): void
}

export const EditorSyntaxStatus = {
  plain: 'plain',
  loading: 'loading',
  ready: 'ready',
  degraded: 'degraded',
  error: 'error',
} as const
export type EditorSyntaxStatus = (typeof EditorSyntaxStatus)[keyof typeof EditorSyntaxStatus]
export type EditorThemeCommitEvent = {
  readonly theme: EditorTheme | null
  readonly colorKey: string | null
  readonly themeId: string | null
}

export type EditorSyntaxCapturePublication = {
  readonly reason: 'structural' | 'theme-recolor' | 'structural-rebind'
  readonly structuralBindingId: number
  readonly retainedRange?: TextOffsetRange
  readonly degraded?: boolean
  readonly colorReceiptStatus?: 'colored' | 'empty' | 'failed'
}

export type EditorSyntaxDocumentStartOptions = SyntaxDocumentContext & {
  readonly documentId: string
  readonly languageId: EditorSyntaxLanguageId | null
  readonly snapshot: PieceTableSnapshot
  readonly textSnapshot: DocumentTextSnapshot
}

export type EditorPreparedDocumentBorrowOptions = {
  readonly configuredTabSize: number
  readonly tabSizePolicy: EditorPreparedTabSizePolicy
  readonly documentConfigurationTag: readonly EditorPreparedTagValue[]
  readonly highlighterConfigurationTag: readonly EditorPreparedTagValue[]
  readonly structuralConfigurationTag: readonly EditorPreparedTagValue[]
}

export type PreparedSyntax = {
  readonly structural: EditorPreparedStructuralBorrow | null
  readonly highlighter: EditorPreparedHighlighterBorrow | null
}

type SyntaxProviderHost = {
  getHighlighterProvider(): {
    readonly provider: EditorHighlighterProvider
    readonly themeProviders: readonly EditorHighlighterProvider[]
  } | null
  getSyntaxProvider(): EditorSyntaxProvider | null
  hasSyntaxProviders(): boolean
  loadHighlighterTheme(signal?: PortableAbortSignal): Promise<EditorTheme | null | undefined>
}

type SyntaxLogInput = {
  readonly action: string
  readonly level: 'debug' | 'info' | 'warn' | 'error'
  readonly error?: { readonly message: string; readonly name?: string; readonly stack?: string }
  readonly syntax: Readonly<Record<string, unknown>>
}

export type SyntaxHostOptions = SyntaxPublicationOptions & {
  readonly pluginHost: SyntaxProviderHost
  readonly workScheduler?: EditorWorkScheduler
  readonly publication?: SyntaxPublication
  getFilename?(): string | undefined
  getCurrentSessionDocumentId(): string
  getLanguageId(): EditorSyntaxLanguageId | null
  getVisibleSyntaxRange(): EditorSyntaxRange | null
  /** Just the rows on screen, without the text kept ready around them for scrolling. */
  getMountedSyntaxRange?(): EditorSyntaxRange | null
  clearSyntaxFolds(): void
  setSyntaxFolds(folds: readonly FoldRange[]): void
  notifyChange(change: DocumentSessionChange | null): void
  setSyntaxCaptures?(
    captures: readonly EditorSyntaxCapture[],
    records?: EditorSyntaxResult['records'],
    publication?: Omit<EditorSyntaxCapturePublication, 'structuralBindingId'>,
  ): void
  /**
   * Whether anything downstream reads raw captures. Captures cost payload on every parse, so a
   * session asks for them only while an inline replacement provider is registered to consume them.
   */
  needsSyntaxCaptures?(): boolean
  notifyThemeChanged(): void
  onDidCommitTheme?(event: EditorThemeCommitEvent): void
  log?(event: SyntaxLogInput): void
}

export type EditorSyntaxRefreshOptions = {
  readonly delayMs?: number
  readonly range?: EditorSyntaxRange | null
  readonly replacePending?: boolean
}

export type RequestGuard = {
  readonly documentVersion: number
  readonly contentVersion: number
  readonly configurationGeneration: number
  readonly parseGeneration: number
  readonly replacementEpoch: number
}

export const EditorSyntaxLoadSource = {
  full: 'full',
  visible: 'visible',
  prefetch: 'prefetch',
  warm: 'warm',
} as const
export type EditorSyntaxLoadSource =
  (typeof EditorSyntaxLoadSource)[keyof typeof EditorSyntaxLoadSource]
export type EditorSyntaxLoadResult = {
  readonly contentVersion: number
  readonly parseGeneration: number
  readonly parseId?: number | null
  readonly baseResult?: EditorSyntaxResult
  readonly range: EditorSyntaxRange | null
  readonly result: EditorSyntaxResult
  readonly source: EditorSyntaxLoadSource
  readonly skipApply?: boolean
  readonly suppressWarm?: boolean
  readonly updatesDocument?: boolean
  /** The rows on screen, asked for ahead of the visible range that is already on its way. */
  readonly firstRows?: boolean
  readonly promotedEntries?: readonly CachedSyntaxRangeEntry[]
  readonly promotedOnly?: boolean
  readonly visibleSequence?: number
  readonly rangeFailure?: {
    readonly range: EditorSyntaxRange
    readonly error: unknown
    readonly change: DocumentSessionChange | null
  }
}
