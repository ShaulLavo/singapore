import { createEditorDocumentSession } from '@singapore-editor/core/internals'
import {
  type DocumentSession,
  type EditorBufferSession,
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
import type {
  EditorDocumentMode,
  EditorEditability,
  EditorOpenDocumentOptions,
  EditorSessionOptions,
  EditorSetTextOptions,
} from './types'

export type EditorDocumentControllerOptions = {
  readonly defaultDocumentMode?: EditorDocumentMode
  readonly defaultEditability?: EditorEditability
  readonly highlightPrefix: string
}

export type EditorDocumentAttachment = {
  readonly documentVersion: number
  readonly internalDocumentId: string
  readonly languageId: EditorSyntaxLanguageId | null
  readonly session: DocumentSession
  readonly textSnapshot: DocumentTextSnapshot
}

export class EditorDocumentController {
  readonly #defaultDocumentMode: EditorDocumentMode | undefined
  private readonly highlightPrefix: string
  #currentTextSnapshot: TextSnapshot = createStringTextSnapshot('')
  #currentSession: DocumentSession | null = null
  #currentSessionOptions: EditorSessionOptions = {}
  #currentDocumentId: string | null = null
  #currentDocumentUri: string | undefined
  #currentDocumentMode: EditorDocumentMode
  #currentEditability: EditorEditability
  #currentLanguageId: EditorSyntaxLanguageId | null = null
  #currentFilename: string | undefined
  #currentDocumentVersion = 0
  #currentTextVersion = 0

  constructor(options: EditorDocumentControllerOptions) {
    this.#defaultDocumentMode = options.defaultDocumentMode
    this.highlightPrefix = options.highlightPrefix
    this.#currentDocumentMode = normalizeEditorDocumentMode(options.defaultDocumentMode)
    this.#currentEditability = normalizeEditorEditability(options.defaultEditability)
  }

  get textSnapshot(): TextSnapshot {
    return this.#currentTextSnapshot
  }

  get liveTextSnapshot(): TextSnapshot {
    return this.#currentSession?.getTextSnapshot() ?? this.#currentTextSnapshot
  }

  get session(): DocumentSession | null {
    return this.#currentSession
  }

  get sessionOptions(): EditorSessionOptions {
    return this.#currentSessionOptions
  }

  get documentId(): string | null {
    return this.#currentDocumentId
  }

  get documentUri(): string | undefined {
    return this.#currentDocumentUri
  }

  get documentMode(): EditorDocumentMode {
    return this.#currentDocumentMode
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

  matchesTextOptions(options: EditorSetTextOptions): boolean {
    return (
      this.#currentSession !== null &&
      normalizeEditorDocumentMode(options.documentMode ?? this.documentMode) ===
        this.documentMode &&
      (options.languageId ?? null) === this.languageId &&
      options.documentUri === this.documentUri &&
      options.filename === this.filename
    )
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
    this.#currentDocumentUri = options.documentUri
    this.#currentDocumentMode = 'session'
    this.#currentLanguageId = options.languageId ?? null
    this.#currentFilename = options.filename
    this.#currentSession = session
    this.#currentSessionOptions = options
    this.setRenderedTextSnapshot(session.getTextSnapshot())

    return {
      documentVersion: this.#currentDocumentVersion,
      internalDocumentId: this.currentSessionDocumentId(),
      languageId: this.#currentLanguageId,
      session,
      textSnapshot: session.getTextSnapshot(),
    }
  }

  detachSession(): void {
    this.#currentSession = null
    this.#currentSessionOptions = {}
  }

  clear(): number {
    this.#currentDocumentVersion += 1
    this.#currentDocumentId = null
    this.#currentDocumentUri = undefined
    this.#currentDocumentMode = normalizeEditorDocumentMode(this.#defaultDocumentMode)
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
    this.#currentDocumentUri = document.documentUri
    this.#currentDocumentMode = normalizeEditorDocumentMode(
      document.documentMode ?? this.#defaultDocumentMode,
    )
    this.#currentLanguageId = document.languageId ?? null
    this.#currentFilename = document.filename
    const created = createEditorDocumentSession(document.text, this.#currentDocumentMode)
    this.#currentSession = created.session
    this.#currentSessionOptions = {}
    this.setRenderedTextSnapshot(this.#currentSession.getTextSnapshot())

    return {
      documentVersion: this.#currentDocumentVersion,
      internalDocumentId: this.currentSessionDocumentId(),
      languageId: this.#currentLanguageId,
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

export function editorBufferSession(session: DocumentSession | null): EditorBufferSession | null {
  if (!session || !('buffer' in session) || !('view' in session)) return null
  return session as EditorBufferSession
}
