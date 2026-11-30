import { createEditorDocumentSession } from '@singapore-editor/core/internals'
import { offsetToPoint } from '@singapore-editor/textbuffer'
import {
  type DocumentSession,
  type EditorBufferSession,
  type DocumentSessionChange,
  resolveSelection,
  createStringTextSnapshot,
  type DocumentTextSnapshot,
  type TextSnapshot,
  type EditorSyntaxLanguageId,
} from '@singapore-editor/core'

import {
  normalizeEditorDocumentMode,
  normalizeEditorEditability,
  type ResetOwnedDocumentOptions,
} from './editorDocument'
import type { EditorSyntaxPipeline } from './language/syntaxPipeline'
import type { EditorPreparedTagValue } from './preparedDocument'
import type {
  EditorDocumentConfiguration,
  EditorDocumentMode,
  EditorEditability,
  EditorOpenDocumentOptions,
  EditorSessionOptions,
  EditorOptions,
  EditorState,
} from './types'

export type EditorDocumentControllerOptions = {
  readonly defaultDocumentMode?: EditorDocumentMode
  readonly defaultLanguageId?: EditorSyntaxLanguageId | null
  readonly defaultEditability?: EditorEditability
  readonly highlightPrefix: string
}

export type EditorDocumentAttachment = {
  readonly documentVersion: number
  readonly session: DocumentSession
  readonly textSnapshot: DocumentTextSnapshot
}

export class EditorDocumentController {
  #defaults: EditorDocumentConfiguration
  #configuration: EditorDocumentConfiguration = {}
  #setOwnedMode: ((mode: EditorDocumentMode) => void) | null = null
  private readonly highlightPrefix: string
  #currentTextSnapshot: TextSnapshot = createStringTextSnapshot('')
  #currentSession: DocumentSession | null = null
  #currentSessionOptions: Pick<EditorSessionOptions, 'onChange'> = {}
  #currentDocumentId: string | null = null
  #currentDocumentMode: EditorDocumentMode
  #currentEditability: EditorEditability
  #currentLanguageId: EditorSyntaxLanguageId | null = null
  #currentFilename: string | undefined
  #currentDocumentVersion = 0
  #currentTextVersion = 0

  constructor(options: EditorDocumentControllerOptions) {
    this.#defaults = {
      documentMode: options.defaultDocumentMode,
      languageId: options.defaultLanguageId,
    }
    this.highlightPrefix = options.highlightPrefix
    this.#currentDocumentMode = normalizeEditorDocumentMode(options.defaultDocumentMode)
    this.#currentEditability = normalizeEditorEditability(options.defaultEditability)
  }

  get textSnapshot(): TextSnapshot {
    return this.#currentTextSnapshot
  }

  get session(): DocumentSession | null {
    return this.#currentSession
  }

  get sessionOptions(): Pick<EditorSessionOptions, 'onChange'> {
    return this.#currentSessionOptions
  }

  get documentId(): string | null {
    return this.#currentDocumentId
  }

  get documentMode(): EditorDocumentMode {
    return this.#currentDocumentMode
  }

  get requestedMode(): EditorDocumentMode | undefined {
    return this.#configuration.documentMode
  }

  get editability(): EditorEditability {
    return this.#currentEditability
  }

  get filename(): string | undefined {
    return this.#currentFilename
  }

  get languageId(): EditorSyntaxLanguageId | null {
    return this.#currentLanguageId
  }

  get documentVersion(): number {
    return this.#currentDocumentVersion
  }

  get textVersion(): number {
    return this.#currentTextVersion
  }

  setRenderedTextSnapshot(textSnapshot: TextSnapshot): void {
    if (this.#currentTextSnapshot === textSnapshot) return

    this.#currentTextSnapshot = textSnapshot
    this.#currentTextVersion += 1
  }

  setEditability(editability: EditorEditability): boolean {
    const next = normalizeEditorEditability(editability)
    if (this.#currentEditability === next) return false

    this.#currentEditability = next
    return true
  }

  configure(configuration: EditorDocumentConfiguration): 'syntax' | 'mode' | undefined {
    if (!this.#currentSession) return
    const previous = this.#configuration
    this.#configuration = { ...previous, ...configuration }
    const nextMode = this.#setOwnedMode ? this.#ownedMode() : 'session'
    const nextLanguage = this.#language()
    const nextFilename = this.#configuration.filename
    const syntaxChanged =
      this.#currentLanguageId !== nextLanguage ||
      this.#currentFilename !== nextFilename ||
      (!this.#setOwnedMode && !sameAnalysisConfiguration(previous, this.#configuration))
    const modeChanged = this.#currentDocumentMode !== nextMode
    if (modeChanged) this.#setOwnedMode?.(nextMode)
    this.#currentDocumentMode = nextMode
    this.#currentLanguageId = nextLanguage
    this.#currentFilename = nextFilename
    if (syntaxChanged) return 'syntax'
    if (modeChanged) return 'mode'
  }

  setDefaults(options: Pick<EditorOptions, 'documentMode' | 'languageId'>): void {
    this.#defaults = { documentMode: options.documentMode, languageId: options.languageId }
  }

  #ownedMode(): EditorDocumentMode {
    return normalizeEditorDocumentMode(
      this.#configuration.documentMode ?? this.#defaults.documentMode,
    )
  }

  #language(): EditorSyntaxLanguageId | null {
    const language = this.#configuration.languageId
    return language === undefined ? (this.#defaults.languageId ?? null) : language
  }

  syntaxSource(session: DocumentSession) {
    return {
      documentId: this.currentSessionDocumentId(),
      languageId: this.languageId,
      snapshot: session.getSnapshot(),
      textSnapshot: session.getTextSnapshot(),
      highlighterConfigurationTag: this.#configuration.highlighterConfigurationTag,
      structuralConfigurationTag: this.#configuration.structuralConfigurationTag,
    }
  }

  get analysisOptions(): EditorDocumentConfiguration {
    return this.#setOwnedMode ? {} : this.#configuration
  }

  captureState(
    syntax: Pick<EditorSyntaxPipeline, 'status' | 'initialHighlightStatus'>,
    change?: DocumentSessionChange | null,
  ): EditorState {
    const session = this.session
    const snapshot = change?.snapshot ?? session?.getSnapshot()
    const length = snapshot?.length ?? this.textSnapshot.length
    const selection = (change?.selections ?? session?.getSelections())?.selections[0]
    const resolved = snapshot && selection ? resolveSelection(snapshot, selection) : null
    const cursor = snapshot ? offsetToPoint(snapshot, resolved?.headOffset ?? length) : null

    return {
      documentId: this.documentId,
      documentMode: this.documentMode,
      editability: this.editability,
      languageId: this.languageId,
      syntaxStatus: syntax.status,
      initialHighlightStatus: syntax.initialHighlightStatus,
      cursor: cursor ?? { row: 0, column: 0 },
      length,
      canUndo: change?.canUndo ?? session?.canUndo() ?? false,
      canRedo: change?.canRedo ?? session?.canRedo() ?? false,
      isDirty: change?.isDirty ?? session?.isDirty() ?? false,
    }
  }

  canEditDocument(): boolean {
    return this.#currentEditability === 'editable' && this.#currentDocumentMode === 'session'
  }

  attachSession(
    session: DocumentSession,
    options: EditorSessionOptions = {},
  ): EditorDocumentAttachment {
    this.#currentDocumentVersion += 1
    this.#currentDocumentId = options.documentId ?? null
    this.#setOwnedMode = null
    const {
      analysis,
      filename,
      languageId,
      preparedDocument,
      documentConfigurationTag,
      structuralConfigurationTag,
      highlighterConfigurationTag,
    } = options
    this.#configuration = {
      analysis,
      filename,
      languageId,
      preparedDocument,
      documentConfigurationTag,
      structuralConfigurationTag,
      highlighterConfigurationTag,
    }
    this.#currentDocumentMode = 'session'
    this.#currentLanguageId = this.#language()
    this.#currentFilename = options.filename
    this.#currentSession = session
    this.#currentSessionOptions = { onChange: options.onChange }
    this.setRenderedTextSnapshot(session.getTextSnapshot())

    return {
      documentVersion: this.#currentDocumentVersion,
      session,
      textSnapshot: session.getTextSnapshot(),
    }
  }

  detachSession(): void {
    this.#currentSession = null
    this.#currentSessionOptions = {}
    this.#setOwnedMode = null
    this.#configuration = {}
  }

  clear(): number {
    this.#currentDocumentVersion += 1
    this.#currentDocumentId = null
    this.#currentDocumentMode = normalizeEditorDocumentMode(this.#defaults.documentMode)
    this.#currentLanguageId = null
    this.#currentFilename = undefined
    this.setRenderedTextSnapshot(createStringTextSnapshot(''))
    this.detachSession()
    return this.#currentDocumentVersion
  }

  resetOwnedDocument(
    document: EditorOpenDocumentOptions,
    options: ResetOwnedDocumentOptions,
  ): EditorDocumentAttachment & { readonly text: string } {
    this.#currentDocumentVersion += 1
    this.#currentDocumentId =
      options.documentId ??
      (options.persistentIdentity ? this.#generatedDocumentId(this.#currentDocumentVersion) : null)
    this.#configuration = {
      documentMode: document.documentMode,
      languageId: document.languageId,
      filename: document.filename,
    }
    this.#currentDocumentMode = this.#ownedMode()
    this.#currentLanguageId = this.#language()
    this.#currentFilename = document.filename
    const created = createEditorDocumentSession(document.text, this.#currentDocumentMode)
    this.#setOwnedMode = created.setMode
    this.#currentSession = created.session
    this.#currentSessionOptions = {}
    this.setRenderedTextSnapshot(this.#currentSession.getTextSnapshot())

    return {
      documentVersion: this.#currentDocumentVersion,
      session: this.#currentSession,
      textSnapshot: this.#currentSession.getTextSnapshot(),
      text: created.text,
    }
  }

  currentSessionDocumentId(): string {
    return this.#currentDocumentId ?? this.#generatedOpenSessionId(this.#currentDocumentVersion)
  }

  #generatedDocumentId(documentVersion: number): string {
    return `${this.highlightPrefix}-document-${documentVersion}`
  }

  #generatedOpenSessionId(documentVersion: number): string {
    return `${this.highlightPrefix}-open-${documentVersion}`
  }
}

function sameAnalysisConfiguration(
  left: EditorDocumentConfiguration,
  right: EditorDocumentConfiguration,
): boolean {
  return (
    left.analysis === right.analysis &&
    left.preparedDocument === right.preparedDocument &&
    sameTag(left.documentConfigurationTag, right.documentConfigurationTag) &&
    sameTag(left.structuralConfigurationTag, right.structuralConfigurationTag) &&
    sameTag(left.highlighterConfigurationTag, right.highlighterConfigurationTag)
  )
}

function sameTag(
  left: readonly EditorPreparedTagValue[] = [],
  right: readonly EditorPreparedTagValue[] = [],
): boolean {
  return (
    left === right ||
    (left.length === right.length && left.every((value, index) => Object.is(value, right[index])))
  )
}

export function editorBufferSession(session: DocumentSession | null): EditorBufferSession | null {
  if (!session || !('buffer' in session) || !('view' in session)) return null
  return session as EditorBufferSession
}
