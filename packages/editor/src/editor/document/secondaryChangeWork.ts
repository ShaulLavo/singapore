import {
  type DocumentSessionChange,
  measureEditorPerformance,
  traceEditorPerformanceTask,
  DocumentSessionChangeKind,
} from '@singapore-editor/core'
import type { EditorDocumentController } from '../documentController'
import type { EditorSyntaxInstallation } from '../language/syntaxPipeline'
import { isTextSessionChange } from '../operation'
import type { EditorSecondaryWorkScheduler } from '../secondaryWorkScheduler'
import type { EditorInlinePresentation } from '../view/inlinePresentation'

const RAPID_INPUT_SECONDARY_WORK_DELAY_MS = 150

// A sustained typing run never leaves a 150ms gap, so a pure debounce would
// defer syntax and feature work for as long as the user keeps typing. This is
// the ceiling on that wait, measured from the first keystroke of the burst.
const RAPID_INPUT_SECONDARY_WORK_MAX_DELAY_MS = 400

const RAPID_INPUT_TIMING_NAMES = new Set([
  'input.beforeinput',
  'input.composition',
  'input.keydownFallback',
  'input.backspace',
  'input.delete',
])

export class EditorSecondaryChangeWork {
  constructor(
    private readonly document: EditorDocumentController,
    private readonly syntaxInstallation: EditorSyntaxInstallation,
    private readonly inline: EditorInlinePresentation,
    private readonly secondaryWork: EditorSecondaryWorkScheduler,
    private readonly notifyFeatures: (change: DocumentSessionChange | null) => void,
  ) {}

  get hasDeferredFeatures(): boolean {
    return this.secondaryWork.has('editor.featureContributions')
  }

  private sessionChangeVersion = 0

  refreshSyntax(
    documentVersion: number,
    change: DocumentSessionChange | null,
    options: { readonly delayMs?: number } = {},
  ): void {
    // A new document: edit-triggered replacements are derived from its text at once, and the old
    // document's syntax-derived ones go.
    if (!change) {
      this.inline.refreshInlineMap('drop')
      this.secondaryWork.cancel('editor.featureContributions')
    }
    this.syntaxInstallation.pipeline.refresh(documentVersion, change, options)
  }

  schedule(change: DocumentSessionChange, timingName: string, documentVersion: number): void {
    if (isTextSessionChange(change)) this.sessionChangeVersion += 1
    const version = this.sessionChangeVersion
    if (!this.shouldDeferSecondarySessionWork(change, timingName)) {
      this.runSecondarySessionChangeWork(documentVersion, change)
      return
    }

    // Syntax refreshes immediately via deferred single-flight coalescing in EditorSyntaxController,
    // while synchronous text-derived feature/decoration contributions stay debounced.
    measureEditorPerformance('editor.refreshSyntax', () =>
      this.refreshSyntax(documentVersion, change),
    )
    this.scheduleDeferredFeatureContributions(change, version, documentVersion)
  }

  private scheduleDeferredFeatureContributions(
    change: DocumentSessionChange,
    sessionChangeVersion: number,
    documentVersion: number,
  ): void {
    this.secondaryWork.schedule({
      key: 'editor.featureContributions',
      delayMs: RAPID_INPUT_SECONDARY_WORK_DELAY_MS,
      maxDelayMs: RAPID_INPUT_SECONDARY_WORK_MAX_DELAY_MS,
      version: sessionChangeVersion,
      isCurrent: (version) =>
        version === this.sessionChangeVersion && this.isCurrent(documentVersion),
      run: traceEditorPerformanceTask('editor.secondary.features', () =>
        measureEditorPerformance('editor.notifyEditorFeatureContributions', () =>
          this.notifyFeatures(change),
        ),
      ),
    })
  }

  isCurrent(documentVersion: number): boolean {
    return this.document.session !== null && documentVersion === this.document.documentVersion
  }

  private runSecondarySessionChangeWork(
    documentVersion: number,
    change: DocumentSessionChange,
  ): void {
    measureEditorPerformance('editor.refreshSyntax', () =>
      this.refreshSyntax(documentVersion, change),
    )
    if (change.edits.length > 0) {
      this.secondaryWork.cancel('editor.featureContributions')
    }
    measureEditorPerformance('editor.notifyEditorFeatureContributions', () =>
      this.notifyFeatures(change),
    )
  }

  private shouldDeferSecondarySessionWork(
    change: DocumentSessionChange,
    timingName: string,
  ): boolean {
    if (
      change.kind === DocumentSessionChangeKind.selection ||
      change.kind === DocumentSessionChangeKind.synchronize ||
      change.kind === DocumentSessionChangeKind.none
    ) {
      return false
    }
    return RAPID_INPUT_TIMING_NAMES.has(timingName)
  }
}
