import {
  createEditorBufferSession,
  type DocumentSession,
  type EditorBufferSession,
  type EditorTextBuffer,
  type EditorViewSession,
  type TextSnapshot,
} from '@singapore-editor/core'
import type { Editor } from './Editor'
import type {
  EditorDocumentConfiguration,
  EditorOpenDocumentOptions,
  EditorSessionOptions,
} from './types'

type EditorBindingDocumentFields = Omit<EditorSessionOptions, 'documentId'> & {
  readonly documentId?: string
  readonly documentMode?: EditorDocumentConfiguration['documentMode']
}

export type EditorBindingUncontrolledDocument = EditorBindingDocumentFields & {
  readonly defaultText?: string
  readonly text?: never
  readonly buffer?: never
  readonly view?: never
  readonly session?: never
}

export type EditorBindingControlledDocument = EditorBindingDocumentFields & {
  readonly text: string
  readonly defaultText?: never
  readonly buffer?: never
  readonly view?: never
  readonly session?: never
}

export type EditorBindingLiveDocument = EditorBindingDocumentFields & {
  readonly buffer?: EditorTextBuffer | null
  readonly view?: EditorViewSession | null
  readonly session?: DocumentSession | null
  readonly text?: never
  readonly defaultText?: never
}

export type EditorBindingDocument =
  | EditorBindingUncontrolledDocument
  | EditorBindingControlledDocument
  | EditorBindingLiveDocument

const NO_DOCUMENT = Symbol('no-document')
type DocumentKey = string | typeof NO_DOCUMENT

export type EditorDocumentOptionSync = ReturnType<typeof createEditorDocumentOptionSync>

/** Shared document reconciliation for framework bindings. */
export function createEditorDocumentOptionSync() {
  let key: DocumentKey = NO_DOCUMENT
  let generation = 0
  let knownText: string | null = null
  let knownSource: TextSnapshot | null = null
  let applying = false

  function applyDocumentText(run: () => void): void {
    const previous = applying
    applying = true
    try {
      run()
    } finally {
      applying = previous
    }
  }

  function hasKnownSource(editor: Editor): boolean {
    return knownSource === editor.getTextSnapshot()
  }

  function applySameDocument(editor: Editor, document: EditorBindingDocument): void {
    const { text } = document
    const configuration = documentConfiguration(document)
    const pendingText = text === knownText && hasKnownSource(editor) ? undefined : text
    editor.runWhenCompositionEnds(() => {
      applyDocumentText(() => {
        if (pendingText === undefined || (pendingText === knownText && hasKnownSource(editor)))
          return editor.configureDocument(configuration)

        knownText = pendingText
        editor.syncText(pendingText, configuration)
        knownSource = editor.getTextSnapshot()
      })
    })
  }

  return {
    generation: () => generation,
    knownText: () => knownText,
    hasKnownSource,
    setKnownText: (text: string | null, source: TextSnapshot | null = null) => {
      knownText = text
      knownSource = source
    },
    applyingDocumentText: () => applying,
    clear: () => {
      key = NO_DOCUMENT
      generation += 1
      knownText = null
      knownSource = null
    },
    openImperatively: (document: EditorOpenDocumentOptions) => {
      key = documentKey(document)
      generation += 1
      knownText = document.text
      knownSource = null
    },
    sync(editor: Editor | null, document: EditorBindingDocument | null | undefined) {
      if (!editor) return

      const nextKey = documentKey(document)
      if (nextKey !== key) {
        key = nextKey
        generation += 1
        knownText = null
        knownSource = null
        applyDocumentText(() => {
          knownText = openDocument(editor, document)
          knownSource = editor.getTextSnapshot()
        })
        return
      }
      if (document) applySameDocument(editor, document)
    },
  }
}

function documentConfiguration(document: EditorBindingDocument): EditorDocumentConfiguration {
  const { documentMode, documentUri, filename, languageId } = document
  const basic = { documentMode, documentUri, filename, languageId }
  if (!(document.session || (document.buffer && document.view))) return basic

  return {
    ...basic,
    analysis: document.analysis,
    preparedDocument: document.preparedDocument,
    documentConfigurationTag: document.documentConfigurationTag,
    structuralConfigurationTag: document.structuralConfigurationTag,
    highlighterConfigurationTag: document.highlighterConfigurationTag,
  }
}

function openDocument(
  editor: Editor,
  document: EditorBindingDocument | null | undefined,
): string | null {
  if (!document) {
    editor.clearDocument()
    return null
  }

  const session = documentSession(document)
  const scrollPosition = document.scrollPosition ?? document.view?.getScrollPosition()
  if (session) {
    editor.attachSession(session, { ...document, scrollPosition })
    return null
  }

  const text = document.text ?? document.defaultText ?? ''
  editor.openDocument({ ...document, text, scrollPosition })
  return text
}

function documentKey(
  document: EditorBindingDocument | EditorOpenDocumentOptions | null | undefined,
): DocumentKey {
  if (!document) return NO_DOCUMENT
  const documentId = document.documentId ?? ''
  if ('buffer' in document && document.buffer && document.view)
    return JSON.stringify([documentId, identity(document.buffer), identity(document.view)])
  if ('session' in document && document.session)
    return JSON.stringify([documentId, identity(document.session)])
  return JSON.stringify([documentId])
}

const identities = new WeakMap<object, number>()
let nextIdentity = 0

function identity(object: object): number {
  const previous = identities.get(object)
  if (previous !== undefined) return previous
  const id = nextIdentity++
  identities.set(object, id)
  return id
}

const bufferSessions = new WeakMap<
  EditorTextBuffer,
  WeakMap<EditorViewSession, EditorBufferSession>
>()

function documentSession(document: EditorBindingDocument): DocumentSession | null {
  const { buffer, view } = document
  if (!buffer || !view) return document.session ?? null

  let views = bufferSessions.get(buffer)
  if (!views) {
    views = new WeakMap()
    bufferSessions.set(buffer, views)
  }
  const existing = views.get(view)
  if (existing) return existing

  const session = createEditorBufferSession(buffer, view)
  views.set(view, session)
  return session
}
