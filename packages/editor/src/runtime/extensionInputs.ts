import type {
  EditorDisposable,
  EditorSyntaxCapture,
  EditorSyntaxLanguageId,
  EditorSyntaxProvider,
  EditorSyntaxRange,
  EditorTokenStore,
  FoldRange,
  SelectionAffinity,
  TextOffsetRange,
  TextReadSnapshot,
} from '@singapore-editor/core'
import type { EditorSyntaxRecords } from '@singapore-editor/core/internals'
import type { EditorKeymapNodeOptions } from '../editor/hotkeys'
import type { InlineReplacementSpec } from '../text/inlineMap'

export type EditorResolvedSelection = {
  readonly anchorOffset: number
  readonly headOffset: number
  readonly startOffset: number
  readonly endOffset: number
  readonly affinity: SelectionAffinity
}

export type EditorInlineReplacementContext = {
  readonly registerKeymapNode?: (options: EditorKeymapNodeOptions) => EditorDisposable
  readonly records?: EditorSyntaxRecords
  /** Source offset span covered by current non-degraded syntax records/captures, when known. */
  readonly recordsRange?: TextOffsetRange
  readonly textSnapshot: TextReadSnapshot
  readonly languageId: EditorSyntaxLanguageId | null
  readonly captures: readonly EditorSyntaxCapture[]
  /** Where the carets are, so a provider can leave the token being typed as text. */
  readonly selections: readonly EditorResolvedSelection[]
}

/**
 * Derives the spans a document renders something else in place of — hidden markdown fences, a bullet
 * standing in for `-`, and so on. Called with fresh syntax captures whenever the parse settles.
 * Providers compose: every registered provider contributes, and overlapping spans are resolved by
 * the inline map, outermost first.
 */
export type EditorInlineReplacementProvider = (
  context: EditorInlineReplacementContext,
) => readonly InlineReplacementSpec[]

/**
 * `'syntax'` (the default) reruns a provider when captures land and turns captures on while it is
 * registered. `'edit'` reruns it when text changes, so a span derived from the text is in the map
 * that operation paints. The inline map handles selection-driven reveal.
 */
export const EditorInlineReplacementTrigger = { syntax: 'syntax', edit: 'edit' } as const
export type EditorInlineReplacementTrigger =
  (typeof EditorInlineReplacementTrigger)[keyof typeof EditorInlineReplacementTrigger]
export type EditorInlineReplacementProviderOptions = {
  /** Request current syntax when an edit-triggered provider consumes parsed records. */
  readonly requiresSyntax?: boolean
  readonly trigger?: EditorInlineReplacementTrigger
  readonly priority?: number
}

export type EditorInlineReplacementRegistration = EditorDisposable & { invalidate(): void }

export type EditorInlineReplacementSource = {
  readonly order: number
  readonly priority: number
  readonly requiresSyntax?: boolean
  readonly provide: EditorInlineReplacementProvider
  readonly trigger: EditorInlineReplacementTrigger
}

export type EditorSelectionRangeContext = {
  readonly textSnapshot: TextReadSnapshot
  readonly languageId: EditorSyntaxLanguageId | null
  /** The caret the ladder is being built around; a provider that knows only a point uses this. */
  readonly offset: number
  readonly selection: TextOffsetRange
  /**
   * Enclosing constructs the last structural parse reported, so a grammar-backed provider answers
   * from the parse the document already paid for instead of asking for one of its own.
   */
  readonly folds: readonly FoldRange[]
}

/**
 * One source of candidate ranges around a caret, in no particular order.
 *
 * Ranking is deliberately not a provider's job: a source that knows about brackets cannot compare
 * its ranges against one that knows about words, so each hands back a bucket and the expand/shrink
 * ladder is the single place that turns the union into the sequence a reader walks up.
 */
export type EditorSelectionRangeProvider = (
  context: EditorSelectionRangeContext,
) => readonly TextOffsetRange[]

export type EditorSyntaxProviderRole = 'primary' | 'fallback'

export type EditorViewportHighlightRequest = {
  readonly textSnapshot: TextReadSnapshot
  readonly languageId: EditorSyntaxLanguageId | null
  readonly filename?: string
  /** Uncovered parts of the mounted text, in document UTF-16 coordinates. */
  readonly ranges: readonly EditorSyntaxRange[]
}

/** Synchronous colors for the next paint. A registered analysis provider always has priority. */
export type EditorViewportHighlighter = {
  /** Preview colors never settle highlighting or supply rich copy, even without a backend. */
  readonly mode: 'standalone' | 'preview'
  /** Allow setup diagnostics to check a language without scanning any text. */
  supportsLanguage?(languageId: string, filename?: string): boolean
  /** Omit offscreen rows when the mounted text would exceed this many UTF-16 units. */
  readonly maxInputLength?: number
  /** Return null for unsupported languages. Read only a bounded window of the snapshot. */
  highlight(request: EditorViewportHighlightRequest): EditorTokenStore | null
}

export type EditorSyntaxRegistration = {
  readonly registrationId: symbol
  readonly role: EditorSyntaxProviderRole
  readonly provider: EditorSyntaxProvider
}

export type EditorSyntaxProviderRegistration = EditorDisposable &
  Pick<EditorSyntaxRegistration, 'registrationId'>

/** Which documents a provider answers for. */
export type EditorLanguageFeatureSelector = {
  /** `'*'` answers for every document, including one whose language is unknown. */
  readonly language: EditorSyntaxLanguageId | '*'
  /** Separates providers that fit the document equally well; higher is asked first, default 0. */
  readonly priority?: number
}

export type EditorPluginLifecycleState = {
  readonly active: boolean
  readonly managed: boolean
  readonly manual: boolean
  /** Another plugin in this editor uses it. */
  readonly used: boolean
}
