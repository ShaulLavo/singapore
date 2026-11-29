import { normalizeLineEndings } from '@singapore-editor/textbuffer'
import type { EditorPasteContext } from '../../plugins'
import { BoundedMarkup, escapeHtmlText, MAX_RICH_TEXT_SOURCE_LENGTH } from './richText'

export type ClipboardMetadata = {
  /** The text each selection contributed, in document order. */
  readonly perSelection: readonly string[]
  /** The copy came from carets that selected nothing, so its text is whole lines. */
  readonly pasteOnNewLine: boolean
}

const METADATA_ATTRIBUTE = 'data-singapore-clipboard-v1'
const METADATA_MARKER = /<div data-singapore-clipboard-v1="([^"]+)"/u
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
  styledHtml: string | null = null,
): void {
  data.setData('text/plain', text)
  const html = clipboardHtml(text, metadata, styledHtml)
  if (html) data.setData('text/html', html)
  else data.setData(CLIPBOARD_METADATA_TYPE, JSON.stringify(metadata))
}

export function clipboardHtml(
  text: string,
  metadata: ClipboardMetadata,
  styledHtml: string | null,
): string | null {
  if (text.length > MAX_RICH_TEXT_SOURCE_LENGTH) return null
  if (!styledHtml && !metadata.pasteOnNewLine && metadata.perSelection.length === 1) return null

  // Chromium gives ClipboardEvent and Async Clipboard different custom format
  // stores. Both routes carry this attribute on the standard HTML flavor.
  const encoded = encodeURIComponent(JSON.stringify(metadata))
  const output = new BoundedMarkup()
  if (!output.append(`<div ${METADATA_ATTRIBUTE}="${encoded}" style="white-space: pre-wrap;">`))
    return null
  if (!output.append(styledHtml ?? escapeHtmlText(text))) return null
  return output.append('</div>') ? output.toString() : null
}

export function readClipboardPayload(
  data: EditorPasteContext['dataTransfer'],
  metadataHtml: string | null = data.getData('text/html'),
): ClipboardReadPayload {
  const text = normalizeLineEndings(data.getData('text/plain'))
  const encoded = metadataHtml?.match(METADATA_MARKER)?.[1]
  const json = decodeMetadataAttribute(encoded) ?? data.getData(CLIPBOARD_METADATA_TYPE)
  return { data, text, metadata: json ? parseClipboardMetadata(json, text) : null }
}

function decodeMetadataAttribute(encoded: string | undefined): string | null {
  if (!encoded) return null
  try {
    return decodeURIComponent(encoded)
  } catch {
    return null
  }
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
