import { normalizeLineEndings } from '@singapore-editor/textbuffer'
import type { EditorPasteContext } from '../../plugins'

export type ClipboardMetadata = {
  /** The text each selection contributed, in document order. */
  readonly perSelection: readonly string[]
  /** The copy came from carets that selected nothing, so its text is whole lines. */
  readonly pasteOnNewLine: boolean
}

export const CLIPBOARD_METADATA_TYPE = 'application/x-editor-clipboard'

export type ClipboardReadPayload = {
  readonly data: EditorPasteContext['dataTransfer']
  readonly text: string
  readonly metadata: ClipboardMetadata | null
}

export function writeClipboardPayload(
  data: DataTransfer,
  text: string,
  metadata: ClipboardMetadata,
): void {
  data.setData('text/plain', text)
  data.setData(CLIPBOARD_METADATA_TYPE, JSON.stringify(metadata))
}

export function readClipboardPayload(
  data: EditorPasteContext['dataTransfer'],
): ClipboardReadPayload {
  const text = normalizeLineEndings(data.getData('text/plain'))
  const encoded = data.getData(CLIPBOARD_METADATA_TYPE)
  return { data, text, metadata: encoded ? parseClipboardMetadata(encoded, text) : null }
}

function parseClipboardMetadata(encoded: string, text: string): ClipboardMetadata | null {
  const parsed = parseJson(encoded)
  if (typeof parsed !== 'object' || parsed === null) return null
  if (!('perSelection' in parsed) || !('pasteOnNewLine' in parsed)) return null

  const { perSelection, pasteOnNewLine } = parsed
  if (typeof pasteOnNewLine !== 'boolean') return null
  if (!Array.isArray(perSelection) || perSelection.length === 0) return null
  if (!perSelection.every((entry): entry is string => typeof entry === 'string')) return null
  const fragments = perSelection.map(normalizeLineEndings)
  if (
    pasteOnNewLine &&
    fragments.some((line) => !line.endsWith('\n') || line.indexOf('\n') !== line.length - 1)
  )
    return null
  if (fragments.join(pasteOnNewLine ? '' : '\n') !== text) return null

  return { perSelection: fragments, pasteOnNewLine }
}

function parseJson(encoded: string): unknown {
  try {
    return JSON.parse(encoded)
  } catch {
    return null
  }
}
