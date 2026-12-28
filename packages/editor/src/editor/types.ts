import type { EditorDocumentAnalysis } from '@singapore-editor/core/internals'
import type { ShortcutConflictDiagnostic } from '../keymap/pluginShortcuts'
import type { EditorSuspiciousCharactersOptions } from '../unicode/unicodeHighlight'
import type {
  DocumentSessionApplyEditsOptions,
  DocumentSessionChange,
  EditorSyntaxLanguageId,
  EditorTheme,
  EditorAutoClosingPair,
  TextEdit,
  EditorTokenInput,
  SelectionAffinity,
  EditorWorkScheduler,
} from '@singapore-editor/core'

import type { EditorThemeCommitEvent, EditorSyntaxStatus } from './language/syntaxControllerTypes'
import type {
  EditorInitialHighlightStatus,
  EditorInitialPaintEvent,
  EditorPlugin,
  EditorViewportHighlightRequest,
} from '../plugins'

export type { EditorThemeCommitEvent } from './language/syntaxControllerTypes'

import type {
  EditorCursorLineHighlightOptions,
  HiddenCharactersMode,
  VirtualizedTextViewRowPositioning,
  VirtualizedTextViewScrollMode,
  VirtualizedTextViewOptions,
  EditorInputKind,
  EditorInputRoute,
  EditorTokenPainting,
  EditorWrapBreak,
} from '../virtualization/virtualizedTextViewTypes'
import type { BrowserTextMetrics } from '../virtualization/browserMetrics'
import type { EditorScrollPosition } from '../scroll'
import type { EditorKeymapOptions } from '../keymap/presets'
import type { HostedBrowserDispatcher, HostedFocusNode } from '@shaulavo/hotkeys'
import type { EditorKeymapMetadata } from './hotkeys'

import type { EditorPreparedDocument, EditorPreparedTagValue } from './preparedDocument'
import type { EditorHeight } from '../virtualization/viewport/editorHeight'

export type { EditorHeight } from '../virtualization/viewport/editorHeight'
export type { EditorTokenPainting } from '../virtualization/virtualizedTextViewTypes'

/** Minimal interface for the CSS Custom Highlight API registry. */
export interface HighlightRegistry {
  set(name: string, highlight: Highlight): void
  delete(name: string): boolean
}

export type EditorSessionChangeHandler = (change: DocumentSessionChange) => void

export type EditorEditability = 'editable' | 'readonly'

export const EditorDocumentMode = { session: 'session', static: 'static' } as const
export type EditorDocumentMode = (typeof EditorDocumentMode)[keyof typeof EditorDocumentMode]
export const EditorSelectionSyncMode = { sync: 'sync', none: 'none' } as const
export type EditorSelectionSyncMode =
  (typeof EditorSelectionSyncMode)[keyof typeof EditorSelectionSyncMode]
export type TouchMenuItem = {
  readonly id: string
  readonly label: string
  readonly disabled?: boolean
  readonly failureMessage?: string
  run(): void | Promise<void>
}

export type TouchSelectionMenuOptions = {
  readonly items?: (selection: {
    readonly selectedText: string
    readonly editable: boolean
  }) => readonly TouchMenuItem[]
  /** Light feedback on devices that support it. Defaults to false. */
  readonly haptics?: boolean
}

/** @deprecated Use EditorHeight to size an editor. */
export type EditorScrollMode = VirtualizedTextViewScrollMode

export type EditorGutterScroll = NonNullable<VirtualizedTextViewOptions['gutterScroll']>

type EditorRowPositioning = VirtualizedTextViewRowPositioning

export type EditorRangeDecoration = {
  readonly className?: string
  readonly end: number
  readonly start: number
  readonly style?: Partial<CSSStyleDeclaration>
  /**
   * Stacking order against other range decorations, highest paints last. Without it the CSS
   * highlight registry falls back to registration order, which reshuffles as groups scroll in
   * and out of the mounted window.
   */
  readonly zIndex?: number
}

export type { EditorScrollPosition } from '../scroll'

type ViewportHighlightSource = Pick<EditorViewportHighlightRequest, 'languageId' | 'filename'>

export type EditorSessionOptions = {
  readonly filename?: string
  /** Source for viewport colors only, independent of the document parser. */
  readonly viewportHighlight?: ViewportHighlightSource
  readonly analysis?: EditorDocumentAnalysis | null
  readonly documentId?: string | null
  /** Resource URI for integrations that address the attached text. */
  readonly documentUri?: string
  readonly documentConfigurationTag?: readonly EditorPreparedTagValue[]
  readonly highlighterConfigurationTag?: readonly EditorPreparedTagValue[]
  readonly languageId?: EditorSyntaxLanguageId | null
  readonly onChange?: EditorSessionChangeHandler
  readonly preparedDocument?: EditorPreparedDocument | null
  readonly scrollPosition?: EditorScrollPosition
  readonly structuralConfigurationTag?: readonly EditorPreparedTagValue[]
}

export type { EditorSyntaxStatus } from './language/syntaxControllerTypes'

export type EditorState = {
  readonly documentId: string | null
  readonly documentMode: EditorDocumentMode
  readonly editability: EditorEditability
  readonly languageId: EditorSyntaxLanguageId | null
  readonly syntaxStatus: EditorSyntaxStatus
  readonly initialHighlightStatus: EditorInitialHighlightStatus
  readonly cursor: {
    readonly row: number
    readonly column: number
  }
  readonly length: number
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly isDirty: boolean
}

export type EditorChangeHandler = (state: EditorState, change: DocumentSessionChange | null) => void

export type PluginConflictDiagnostic = {
  readonly code: 'PLUGIN_CONFLICT'
  readonly plugin: string
  readonly owners: readonly string[]
  readonly fix: string
}

export type PluginFailureDiagnostic = {
  readonly code: 'PLUGIN_FAILED'
  readonly plugin: string
  readonly phase: 'create' | 'setup' | 'update'
  readonly fix: string
}

export type EditorWriteOperation = 'edit' | 'insertText' | 'replaceText'

export type EditorDiagnostic =
  | PluginConflictDiagnostic
  | PluginFailureDiagnostic
  | ShortcutConflictDiagnostic
  | {
      readonly code: 'MISSING_LANGUAGE_PROVIDER'
      readonly languageId: string
      readonly fix: string
    }
  | {
      readonly code: 'ZERO_HOST_HEIGHT'
      readonly setting: 'height'
      readonly fix: string
    }
  | {
      readonly code: 'READ_ONLY_EDIT'
      readonly operation: EditorWriteOperation
      readonly reason: 'preference' | 'plugin'
      readonly fix: string
    }

/** Group plugins freely and use a boolean condition to switch a group off. */
export type PluginInput = EditorPlugin | readonly PluginInput[] | false | null | undefined

export type EditorOptions = {
  readonly documentKey?: string | null
  /**
   * A paint from `captureSnapshot()`, shown until the document is live. Needs
   * `createPaintSnapshotPlugin()` in `plugins`; without it the snapshot is ignored.
   */
  readonly snapshot?: string | null
  /** Hold saved paint while projections settle; reveal a hidden host before setting ready. */
  readonly presentationReady?: boolean
  readonly onPresentationChange?: (state: 'provisional' | 'live' | 'empty') => void
  readonly defaultText?: string
  readonly languageId?: EditorSyntaxLanguageId | null | undefined
  readonly documentMode?: EditorDocumentMode
  /** Block edits through this view. A read-only plugin hold still takes precedence. */
  readonly readOnly?: boolean | undefined
  readonly editability?: EditorEditability
  readonly theme?: EditorTheme | null | undefined
  /** Selection, load, syntax and document state notifications without copying the text. */
  readonly onStateChange?: EditorChangeHandler
  /** Copy the whole string once per local edit batch, including undo and redo. O(document length). */
  readonly onTextChange?: ((text: string) => void) | undefined
  /** @deprecated Use onStateChange for state or onTextChange for local text edits. */
  readonly onChange?: EditorChangeHandler
  readonly onInitialPaint?: (event: EditorInitialPaintEvent) => void
  readonly onDidCommitTheme?: (event: EditorThemeCommitEvent) => void
  readonly plugins?: readonly PluginInput[] | undefined
  readonly onDiagnostic?: (diagnostic: EditorDiagnostic) => void
  /** Touch selection actions are enabled by default. False hides the menu and keeps touch input. */
  readonly touchSelection?: boolean | TouchSelectionMenuOptions
  readonly keymap?: EditorKeymapOptions | undefined
  readonly hotkeys?: HostedBrowserDispatcher
  readonly hotkeysParent?: HostedFocusNode
  readonly keymapContext?: EditorKeymapMetadata
  readonly cursorLineHighlight?: EditorCursorLineHighlightOptions
  readonly hiddenCharacters?: HiddenCharactersMode | undefined
  /** In pixels. Popups the editor opens follow it. Unset, the stylesheet decides (13px). */
  readonly fontSize?: number | undefined
  /** A CSS `font-family` list. Unset, the stylesheet decides (`monospace`). */
  readonly fontFamily?: string | undefined
  /** Row height in pixels, not a ratio; independent of `fontSize`. */
  readonly lineHeight?: number | undefined
  readonly rangeDecorations?: readonly EditorRangeDecoration[]
  /**
   * Empty pixels at the gutter's leading edge, before the first lane: room between a screen edge
   * and the line numbers. Row decorations and diff tints cover it. Defaults to 0.
   */
  readonly gutterLeadingInset?: number | undefined
  /** `fixed` keeps gutters at the viewport edge; `content` scrolls them with text. Defaults to `fixed`. */
  readonly gutterScroll?: EditorGutterScroll | undefined
  readonly rowGap?: number | undefined
  readonly rowPositioning?: EditorRowPositioning
  /**
   * How mounted rows paint syntax tokens: `'css-highlight'` uses CSS Custom Highlights, `'spans'`
   * renders minimal inline `<span>` runs, and `'auto'` (default) keeps CSS Custom Highlights for
   * virtualized views while falling back to `'spans'` when unsupported or in large unvirtualized views.
   */
  readonly tokenPainting?: EditorTokenPainting
  /**
   * Moves character-step carets by screen direction; word and subword motion stay logical.
   * Defaults off on Windows and on elsewhere.
   */
  readonly rtlMoveVisually?: boolean
  /** Where the editor gets its height. Defaults to `container`. */
  readonly height?: EditorHeight | undefined
  /** Positive CSS pixels. A content-height editor scrolls internally once it reaches this height. */
  readonly maxHeight?: number | undefined
  /** @deprecated Use `height`. Explicit height takes precedence. */
  readonly scrollMode?: EditorScrollMode
  readonly selectionSyncMode?: EditorSelectionSyncMode
  /** Confusable and invisible characters to point out; both families report unless turned off. */
  readonly suspiciousCharacters?: EditorSuspiciousCharactersOptions | undefined
  /**
   * Columns a tab character spans, and the indentation width when `detectIndentation` is off or a
   * document gives no sign of its own. Defaults to 4.
   */
  readonly tabSize?: number | undefined
  /**
   * Guesses each document's indentation width from its text, falling back to `tabSize`. On by
   * default; turn it off where the text is not a document's own, such as a diff projection.
   */
  readonly detectIndentation?: boolean | undefined
  /**
   * Permits installed folding plugins to display regions. When disabled, the
   * fold commands find nothing to fold, as a diff projection needs.
   */
  readonly folding?: boolean | undefined
  /**
   * Hands Tab back to the page instead of indenting with it, for a reader who would otherwise have
   * no key left to leave the editor by. Ctrl+M turns it on and off from inside.
   */
  readonly tabMovesFocus?: boolean | undefined
  readonly textMetrics?: BrowserTextMetrics
  /**
   * `'edit-context'` takes typed text through EditContext where the engine has it (Chromium), so
   * IME, autocorrect and dictation edits arrive with their ranges instead of being diffed out of a
   * textarea. Elsewhere, and by default, the textarea.
   */
  readonly inputRoute?: EditorInputRoute
  /** The input's accessible name. Defaults to "Editor input". */
  readonly ariaLabel?: string | undefined
  /** @deprecated Use ariaLabel. */
  readonly inputLabel?: string
  readonly inputKind?: EditorInputKind | undefined
  /**
   * Leaves room below the last row so it can scroll to the top of the viewport, as desktop code
   * editors do. Off by default: the scroll range ends at the last row.
   */
  readonly scrollPastEnd?: boolean
  /** Soft-wraps long lines to the viewport width instead of scrolling horizontally. */
  readonly wordWrap?: boolean | undefined
  /**
   * Where a wrapped row ends: `'character'` (the default) at the column that fills it, `'word'` at
   * the last word boundary, keeping every replacement on one row.
   */
  readonly wordWrapBreak?: EditorWrapBreak | undefined
  /** Replaces every language's auto-closing pairs; an empty list turns auto-close off. */
  readonly autoClosingPairs?: readonly EditorAutoClosingPair[]
  /** What typing an opener over a selection wraps it with. Unset, the auto-closing pairs. */
  readonly surroundingPairs?: readonly EditorAutoClosingPair[]
  /**
   * Optional shared work scheduler injected by the host. When omitted, the editor owns one
   * `EditorWorkScheduler` shared across all of its internal subsystems and view contributions.
   */
  readonly workScheduler?: EditorWorkScheduler
}

type EditorDocumentTextConfiguration = {
  readonly filename?: string
  /** Source for viewport colors only, for example when displaying selected lines from a file. */
  readonly viewportHighlight?: ViewportHighlightSource
  readonly documentMode?: EditorDocumentMode
  /** Resource URI for integrations that address this text. */
  readonly documentUri?: string
  readonly languageId?: EditorSyntaxLanguageId | null
}

export type EditorDocumentConfiguration = EditorDocumentTextConfiguration &
  Pick<
    EditorSessionOptions,
    | 'analysis'
    | 'documentConfigurationTag'
    | 'highlighterConfigurationTag'
    | 'preparedDocument'
    | 'structuralConfigurationTag'
  >

export type EditorSetTextOptions = EditorDocumentTextConfiguration & {
  readonly scrollPosition?: EditorScrollPosition
  /** Painted with the text. Without them the text arrives uncoloured until a highlighter answers. */
  readonly tokens?: EditorTokenInput
}

export type EditorOpenDocumentOptions = EditorSetTextOptions & {
  readonly text: string
  readonly documentId?: string
}

export type EditorEditHistoryMode = 'record' | 'skip'

export type EditorEditSelection = {
  readonly anchor: number
  readonly affinity?: SelectionAffinity
  readonly head?: number
}

/** Post-edit selections are in the new text's coordinates, primary first as in Editor.setSelections. */
export type EditorEditOptions = DocumentSessionApplyEditsOptions

export type EditorEditInput = TextEdit | readonly TextEdit[]
