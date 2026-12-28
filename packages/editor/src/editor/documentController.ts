import { createEditorDocumentSession } from '@singapore-editor/core/internals'
import {
  type DocumentSession,
  type EditorBufferSession,
  type EditorDisposable,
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
import type { EditorPreparedTagValue } from './preparedDocument'
import { disposableOnce } from '../runtime/disposables'
import type {
  EditorDocumentConfiguration,
  EditorEditability,
  EditorOpenDocumentOptions,
  EditorSessionOptions,
  EditorOptions,
} from './types'
import { EditorDocumentMode } from './types'

export type EditorDocumentControllerOptions = {
  readonly inferLanguage?: (filename?: string) => EditorSyntaxLanguageId | null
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

/** Which part of the view must be refreshed after changing the document configuration. */
export const DocumentConfigurationChange = {
  syntax: 'syntax',
  viewport: 'viewport',
  metadata: 'metadata',
} as const
export type DocumentConfigurationChange =
  (typeof DocumentConfigurationChange)[keyof typeof DocumentConfigurationChange]

export class EditorDocumentController {
  private readonly inferLanguage: EditorDocumentControllerOptions['inferLanguage']
  #defaults: EditorDocumentConfiguration
  #configuration: EditorDocumentConfiguration = {}
  #setOwnedMode: ((mode: EditorDocumentMode) => void) | null = null
  private readonly highlightPrefix: string
  #currentTextSnapshot: TextSnapshot = createStringTextSnapshot('')
  #currentSession: DocumentSession | null = null
  #pristine = true
  #currentSessionOptions: Pick<EditorSessionOptions, 'onChange'> = {}
  #currentDocumentId: string | null = null
  #currentDocumentMode: EditorDocumentMode
  #requestedEditability: EditorEditability
  #readOnlyClaims = 0
  #currentLanguageId: EditorSyntaxLanguageId | null = null
  #currentFilename: string | undefined
  #currentDocumentVersion = 0
  #currentTextVersion = 0

  constructor(options: EditorDocumentControllerOptions) {
    this.inferLanguage = options.inferLanguage
    this.#defaults = {
      documentMode: options.defaultDocumentMode,
      languageId: options.defaultLanguageId,
    }
    this.highlightPrefix = options.highlightPrefix
    this.#currentDocumentMode = normalizeEditorDocumentMode(options.defaultDocumentMode)
    this.#requestedEditability = normalizeEditorEditability(options.defaultEditability)
  }

  get textSnapshot(): TextSnapshot {
    return this.#currentTextSnapshot
  }

  get liveTextSnapshot(): TextSnapshot {
    return this.session?.getTextSnapshot() ?? this.#currentTextSnapshot
  }

  get session(): DocumentSession | null {
    return this.#pristine ? null : this.#currentSession
  }

  // Input needs a caret and history before there is a document for providers to open.
  get inputSession(): DocumentSession | null {
    return this.#currentSession
  }

  /** Neither snapshot nor selection identity can distinguish an intervening edit and undo. */
  trackInputTarget(session = this.inputSession, matchesSelection?: () => boolean): () => boolean {
    const version = this.documentVersion
    const buffer = editorBufferSession(session)?.buffer
    const revision = buffer?.getRevision()
    const snapshot = session?.getSnapshot()
    const selections = session?.getSelections()
    return () =>
      this.documentVersion === version &&
      this.inputSession === session &&
      buffer?.getRevision() === revision &&
      session?.getSnapshot() === snapshot &&
      (matchesSelection ? matchesSelection() : session?.getSelections() === selections)
  }

  get pristine(): boolean {
    return this.#pristine
  }

  createInputSession(): DocumentSession {
    const created = createEditorDocumentSession('', this.#currentDocumentMode)
    this.#setOwnedMode = created.setMode
    this.#currentSession = created.session
    return created.session
  }

  commitInputSession(): DocumentSession {
    if (!this.#currentSession) throw new Error('First edit requires an input session')
    this.#pristine = false
    this.#currentDocumentVersion += 1
    this.#currentLanguageId = this.languageFor(this.#configuration)
    return this.#currentSession
  }

  get sessionOptions(): Pick<EditorSessionOptions, 'onChange'> {
    return this.#currentSessionOptions
  }

  get documentId(): string | null {
    return this.#currentDocumentId
  }

  get documentUri(): string | undefined {
    return this.#configuration.documentUri
  }

  get documentMode(): EditorDocumentMode {
    return this.#currentDocumentMode
  }

  get requestedMode(): EditorDocumentMode | undefined {
    return this.#configuration.documentMode
  }

  get editability(): EditorEditability {
    return this.#readOnlyClaims > 0 ? 'readonly' : this.#requestedEditability
  }

  inspectReadOnly() {
    return {
      requested: this.#requestedEditability === 'readonly',
      effective: this.editability === 'readonly',
      holds: this.#readOnlyClaims,
    }
  }

  get filename(): string | undefined {
    return this.#currentFilename
  }

  get viewportHighlight() {
    return this.#configuration.viewportHighlight
  }

  get languageId(): EditorSyntaxLanguageId | null {
    return this.#currentLanguageId
  }

  get inputLanguageId(): EditorSyntaxLanguageId | null {
    return this.#pristine ? this.languageFor(this.#configuration) : this.languageId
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
    const previous = this.editability
    this.#requestedEditability = normalizeEditorEditability(editability)
    return previous !== this.editability
  }

  holdReadOnly(): EditorDisposable {
    this.#readOnlyClaims += 1
    return disposableOnce(() => {
      this.#readOnlyClaims -= 1
    })
  }

  configure(configuration: EditorDocumentConfiguration): DocumentConfigurationChange | undefined {
    if (!this.session) return
    const previous = this.#configuration
    this.#configuration = { ...previous, ...configuration }
    const nextMode = this.#setOwnedMode ? this.#ownedMode() : 'session'
    const nextLanguage = this.languageFor(this.#configuration)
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
    if (
      previous.viewportHighlight?.languageId !== this.viewportHighlight?.languageId ||
      previous.viewportHighlight?.filename !== this.viewportHighlight?.filename
    )
      return DocumentConfigurationChange.viewport
    if (modeChanged || previous.documentUri !== this.documentUri) return 'metadata'
  }

  patchDefaults(options: Pick<EditorOptions, 'documentMode' | 'languageId'>): boolean {
    const mode = Object.hasOwn(options, 'documentMode')
    const language = Object.hasOwn(options, 'languageId')
    if (!mode && !language) return false
    this.setDefaults({
      documentMode: mode ? options.documentMode : this.#defaults.documentMode,
      languageId: language ? options.languageId : this.#defaults.languageId,
    })
    return true
  }

  setDefaults(options: Pick<EditorOptions, 'documentMode' | 'languageId'>): void {
    this.#defaults = { documentMode: options.documentMode, languageId: options.languageId }
    if (!this.#pristine) return
    this.#currentDocumentMode = this.#ownedMode()
    this.#setOwnedMode?.(this.#currentDocumentMode)
  }

  #ownedMode(): EditorDocumentMode {
    return normalizeEditorDocumentMode(
      this.#configuration.documentMode ?? this.#defaults.documentMode,
    )
  }

  languageFor(
    configuration: EditorDocumentConfiguration,
    documentId: string | null = this.#currentDocumentId,
  ): EditorSyntaxLanguageId | null {
    if (configuration.languageId !== undefined) return configuration.languageId
    if (this.#defaults.languageId !== undefined) return this.#defaults.languageId
    const path = documentId && /[./\\]/.test(documentId) ? documentId : undefined
    return this.inferLanguage?.(configuration.filename ?? path) ?? null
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

  canEditDocument(): boolean {
    return (
      (this.#pristine || this.#currentSession !== null) &&
      this.editability === 'editable' &&
      this.#currentDocumentMode === EditorDocumentMode.session
    )
  }

  attachSession(
    session: DocumentSession,
    options: EditorSessionOptions = {},
  ): EditorDocumentAttachment {
    this.#pristine = false
    this.#currentDocumentVersion += 1
    this.#currentDocumentId = options.documentId ?? null
    this.#setOwnedMode = null
    const {
      analysis,
      documentUri,
      filename,
      viewportHighlight,
      languageId,
      preparedDocument,
      documentConfigurationTag,
      structuralConfigurationTag,
      highlighterConfigurationTag,
    } = options
    this.#configuration = {
      analysis,
      documentUri,
      filename,
      viewportHighlight,
      languageId,
      preparedDocument,
      documentConfigurationTag,
      structuralConfigurationTag,
      highlighterConfigurationTag,
    }
    this.#currentDocumentMode = 'session'
    this.#currentLanguageId = this.languageFor(this.#configuration)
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
    this.#pristine = false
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
    this.#pristine = true
    return this.#currentDocumentVersion
  }

  resetOwnedDocument(
    document: EditorOpenDocumentOptions,
    options: ResetOwnedDocumentOptions,
  ): EditorDocumentAttachment & { readonly text: string } {
    this.#pristine = false
    this.#currentDocumentVersion += 1
    this.#currentDocumentId =
      options.documentId ??
      (options.persistentIdentity ? this.#generatedDocumentId(this.#currentDocumentVersion) : null)
    this.#configuration = {
      documentMode: document.documentMode,
      documentUri: document.documentUri,
      languageId: document.languageId,
      filename: document.filename,
      viewportHighlight: document.viewportHighlight,
    }
    this.#currentDocumentMode = this.#ownedMode()
    this.#currentLanguageId = this.languageFor(this.#configuration)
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
