import type {
  DocumentSession,
  DocumentSessionChange,
  EditorAutoClosingPair,
  EditorSyntaxInjection,
  EditorSyntaxLanguageId,
  EditorTheme,
  EditorTokenStore,
  EditorWorkScheduler,
  TextReadSnapshot,
} from '@singapore-editor/core'
import type { EditorPasteHandler, EditorViewContributionUpdateKind } from '../../plugins'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'
import type { EditorAnnouncer } from '../announce'
import type { SessionChangeOptions } from '../editorUtils'
import type { EditorOptions, EditorSelectionSyncMode, EditorSessionOptions } from '../types'

export type InputSelectionControllerOptions = {
  readonly el: HTMLDivElement
  readonly announcer: EditorAnnouncer
  readonly selectionSyncMode: EditorSelectionSyncMode
  readonly touchSelection: EditorOptions['touchSelection']
  readonly rtlMoveVisually: boolean
  readonly nonCaretOffset: (offset: number) => boolean
  readonly tabSize: number
  /** Whether Tab is the page's key for leaving the editor rather than the editor's for indenting. */
  readonly tabMovesFocus: boolean
  /** Replaces the language's pairs; empty turns auto-close off. */
  readonly autoClosingPairs?: readonly EditorAutoClosingPair[]
  /** What typing an opener over a selection wraps it with; the auto-closing pairs when unset. */
  readonly surroundingPairs?: readonly EditorAutoClosingPair[]
  readonly view: VirtualizedTextView
  readonly workScheduler?: EditorWorkScheduler
  getLanguageId(): EditorSyntaxLanguageId | null
  getSyntaxInjections(): readonly EditorSyntaxInjection[]
  getSession(): DocumentSession | null
  trackInputTarget(session: DocumentSession, matchesSelection?: () => boolean): () => boolean
  isPristine(): boolean
  getSessionOptions(): EditorSessionOptions
  /** Whoever may read a paste as something other than its text, best-fitting handler first. */
  getPasteHandlers(): readonly EditorPasteHandler[]
  /** The two inputs a copy needs to render the range it took as styled markup. */
  getSyntaxTokens(): EditorTokenStore
  getEditorTheme(): EditorTheme | null
  getTextSnapshot(): TextReadSnapshot
  canEditDocument(): boolean
  /** False while a plugin's text gate refuses typed, composed, pasted or dropped text. */
  acceptsText(): boolean
  /** Captures the cursor position before pointer selection changes it. */
  beginPointerJump?(): void
  finishPointerJump?(): void
  cancelPointerJump?(): void
  runInOperation<T>(run: () => T): T
  applySessionChange(
    change: DocumentSessionChange,
    totalName?: string,
    totalStart?: number,
    options?: SessionChangeOptions,
  ): void
  notifyChangeWithTiming(change: DocumentSessionChange): void
  notifyViewContributions(
    kind: EditorViewContributionUpdateKind,
    change?: DocumentSessionChange | null,
  ): void
  /**
   * The character the user typed, after the edit it caused has been applied. A contribution that
   * acts on a keystroke has to read it here: the edit cannot stand in for it. Auto-closing turns a
   * typed `(` into a two-character `()`, and typing over the closer it inserted changes no text at
   * all, so the document change neither says what was pressed nor always happens.
   */
  onDidType(session: DocumentSession, text: string): void
  /** True when a contribution took the press for itself; the editor then leaves it alone. */
  claimPress(event: MouseEvent | TouchEvent): boolean
}
