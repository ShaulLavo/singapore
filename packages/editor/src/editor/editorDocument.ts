import type { EditorEditability, EditorScrollPosition } from './types'
import { EditorDocumentMode, EditorSelectionSyncMode } from './types'

const DEFAULT_EDITABILITY: EditorEditability = 'editable'
const DEFAULT_DOCUMENT_MODE: EditorDocumentMode = 'session'
const DEFAULT_SELECTION_SYNC_MODE: EditorSelectionSyncMode = 'sync'

export type ResetOwnedDocumentOptions = {
  readonly documentId: string | null
  readonly persistentIdentity: boolean
  readonly scrollPosition?: EditorScrollPosition
}

export function normalizeEditorEditability(
  value: EditorEditability | undefined,
): EditorEditability {
  if (value === 'readonly') return 'readonly'
  return DEFAULT_EDITABILITY
}

export function normalizeEditorDocumentMode(
  value: EditorDocumentMode | undefined,
): EditorDocumentMode {
  if (value === EditorDocumentMode.static) return 'static'
  return DEFAULT_DOCUMENT_MODE
}

export function normalizeEditorSelectionSyncMode(
  value: EditorSelectionSyncMode | undefined,
): EditorSelectionSyncMode {
  if (value === EditorSelectionSyncMode.none) return 'none'
  return DEFAULT_SELECTION_SYNC_MODE
}
