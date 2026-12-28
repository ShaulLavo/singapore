import type { InputSelectionController } from './inputSelectionController'
import type { DocumentSession, EditorDisposable } from '@singapore-editor/core'
import type { EditorDocumentController } from '../documentController'
import type { EditorLifecycleLogger } from '../lifecycleLogger'
import { disposableOnce } from '../../runtime/disposables'
import type { EditorContributionLifetime } from '../contributionLifetime'
import { offsetToPoint } from '@singapore-editor/textbuffer'
import type { EditorPressParticipant, EditorCursorStyle } from '../../plugins'
import type { VirtualizedTextView } from '../../virtualization/virtualizedTextView'

function anyReaderHolds(readers: ReadonlySet<() => boolean>): boolean {
  for (const read of readers) {
    if (read()) return true
  }
  return false
}

export class EditorViewInputContributions {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly view: VirtualizedTextView,
    private readonly contributionLifetime: EditorContributionLifetime,
    private readonly telemetry: EditorLifecycleLogger,
  ) {}

  acceptsText(): boolean {
    if (this.textGates.size === 0) return true
    const current = this.document.trackInputTarget()
    for (const accepts of Array.from(this.textGates)) {
      if (!this.textGates.has(accepts)) continue
      if (!accepts() || !current()) return false
      if (this.view.isProvisional || !this.document.canEditDocument()) return false
    }
    return true
  }

  contributedKeymapContext(): Record<string, boolean> {
    const context: Record<string, boolean> = {}
    for (const [key, readers] of this.keymapContextKeys) context[key] = anyReaderHolds(readers)
    return context
  }

  private readonly keymapContextKeys = new Map<string, Set<() => boolean>>()

  registerKeymapContextKey(key: string, read: () => boolean): EditorDisposable {
    const readers = this.keymapContextKeys.get(key) ?? new Set()
    readers.add(read)
    this.keymapContextKeys.set(key, readers)
    return this.contributionLifetime.claim(
      disposableOnce(() => {
        readers.delete(read)
        if (readers.size === 0) this.keymapContextKeys.delete(key)
      }),
    )
  }

  private readonly typedTextListeners = new Set<(text: string) => void>()

  addTypedTextListener(listener: (text: string) => void): EditorDisposable {
    this.typedTextListeners.add(listener)
    return this.contributionLifetime.claim(
      disposableOnce(() => this.typedTextListeners.delete(listener)),
    )
  }

  notifyTyped(session: DocumentSession, text: string): void {
    for (const listener of Array.from(this.typedTextListeners)) {
      // Both first paint and an earlier listener can replace the document synchronously.
      if (session !== this.document.session) return
      if (this.typedTextListeners.has(listener)) listener(text)
    }
  }

  private readonly nonCaretRowFilters = new Set<(bufferRow: number) => boolean>()

  registerNonCaretRows(isNonCaret: (bufferRow: number) => boolean): EditorDisposable {
    this.nonCaretRowFilters.add(isNonCaret)
    return this.contributionLifetime.claim(
      disposableOnce(() => this.nonCaretRowFilters.delete(isNonCaret)),
    )
  }

  isNonCaretOffset(offset: number): boolean {
    if (this.nonCaretRowFilters.size === 0) return false
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot) return false

    const row = offsetToPoint(snapshot, offset).row
    for (const isNonCaret of Array.from(this.nonCaretRowFilters)) {
      if (!this.nonCaretRowFilters.has(isNonCaret)) continue
      if (this.rowRefusedBy(isNonCaret, row)) return true
    }
    return false
  }

  private rowRefusedBy(isNonCaret: (bufferRow: number) => boolean, row: number): boolean {
    try {
      return isNonCaret(row)
    } catch (error) {
      this.telemetry.contributionFailure('view', 'non-caret-row', error)
      return false
    }
  }

  private readonly pressParticipants = new Set<EditorPressParticipant>()

  private readonly textGates = new Set<() => boolean>()

  registerTextGate(accepts: () => boolean): EditorDisposable {
    this.textGates.add(accepts)
    return this.contributionLifetime.claim(disposableOnce(() => this.textGates.delete(accepts)))
  }

  setCursorStyle(style: EditorCursorStyle): void {
    if (style === 'line') {
      this.view.scrollElement.removeAttribute('data-editor-cursor-style')
      return
    }
    this.view.scrollElement.setAttribute('data-editor-cursor-style', style)
  }

  registerPressParticipant(
    participant: EditorPressParticipant,
    input: Pick<InputSelectionController, 'setHasPressParticipants'>,
  ): EditorDisposable {
    this.pressParticipants.add(participant)
    input.setHasPressParticipants(this.pressParticipants.size > 0)
    return this.contributionLifetime.claim(
      disposableOnce(() => {
        this.pressParticipants.delete(participant)
        input.setHasPressParticipants(this.pressParticipants.size > 0)
      }),
    )
  }

  claimPress(event: MouseEvent | TouchEvent): boolean {
    for (const participant of Array.from(this.pressParticipants)) {
      if (!this.pressParticipants.has(participant)) continue
      if (this.pressClaimedBy(participant, event)) return true
    }
    // Descendant controls own touch presses before compatibility mousedown handlers can cancel them.
    if (!('touches' in event) || !(event.target instanceof Element)) return false
    if (!this.view.scrollElement.contains(event.target)) return false
    for (
      let target: Element | null = event.target;
      target && target !== this.view.scrollElement;
      target = target.parentElement
    ) {
      if (
        target.matches(
          'button, input, select, textarea, a[href], [role="button"], [contenteditable="true"]',
        )
      )
        return true
    }
    return false
  }

  private pressClaimedBy(
    participant: EditorPressParticipant,
    event: MouseEvent | TouchEvent,
  ): boolean {
    try {
      return participant(event)
    } catch (error) {
      this.telemetry.contributionFailure('view', 'press', error)
      return false
    }
  }
}
