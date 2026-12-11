import type { ClipboardPayload } from './clipboardEdits'
import {
  CLIPBOARD_METADATA_TYPE,
  clipboardHtml,
  readClipboardPayload,
  type ClipboardReadPayload,
} from '../editing/clipboardMetadata'
import { ClipboardCommand } from './clipboardCommand'

const WEB_METADATA_TYPE = `web ${CLIPBOARD_METADATA_TYPE}`

export function asyncClipboard(
  window: (Window & typeof globalThis) | null,
  action: 'copy' | 'cut' | 'paste',
): Clipboard | null {
  const clipboard = window?.navigator.clipboard
  if (!clipboard) return null
  if (action === ClipboardCommand.paste) {
    return typeof clipboard.read === 'function' || typeof clipboard.readText === 'function'
      ? clipboard
      : null
  }
  return typeof clipboard.write === 'function' || typeof clipboard.writeText === 'function'
    ? clipboard
    : null
}

export async function writeAsyncClipboard(
  window: (Window & typeof globalThis) | null,
  clipboard: Clipboard,
  action: 'copy' | 'cut',
  payload: ClipboardPayload,
  richTextHtml: () => string | null,
): Promise<void> {
  const ClipboardItemCtor = window?.ClipboardItem ?? globalThis.ClipboardItem
  const BlobCtor = window?.Blob ?? globalThis.Blob
  const html = clipboardHtml(
    payload.text,
    payload.metadata,
    action === ClipboardCommand.copy ? richTextHtml() : null,
  )
  const carryMetadata = html === null && ClipboardItemCtor?.supports?.(WEB_METADATA_TYPE)
  const preferClipboardItem =
    html !== null || carryMetadata || typeof clipboard.writeText !== 'function'
  if (
    preferClipboardItem &&
    typeof clipboard.write === 'function' &&
    typeof ClipboardItemCtor === 'function' &&
    typeof BlobCtor === 'function'
  ) {
    // Chromium strips the leading BOM when it decodes a Blob, but preserves string entries.
    const items: Record<string, string | Blob> = {
      'text/plain': payload.text.startsWith('\uFEFF')
        ? payload.text
        : new BlobCtor([payload.text], { type: 'text/plain' }),
    }
    if (html) items['text/html'] = new BlobCtor([html], { type: 'text/html' })
    const metadata = carryMetadata
      ? new BlobCtor([JSON.stringify(payload.metadata)], { type: CLIPBOARD_METADATA_TYPE })
      : null
    await writeClipboardItem(clipboard, ClipboardItemCtor, items, metadata, payload.text)
    return
  }
  await clipboard.writeText(payload.text)
}

async function writeClipboardItem(
  clipboard: Clipboard,
  Item: typeof ClipboardItem,
  items: Record<string, string | Blob>,
  metadata: Blob | null,
  text: string,
): Promise<void> {
  if (metadata) {
    try {
      await clipboard.write([new Item({ ...items, [WEB_METADATA_TYPE]: metadata })])
      return
    } catch {
      // Support for the format does not guarantee that the platform will accept it.
    }
  }
  try {
    await clipboard.write([new Item(items)])
  } catch (error) {
    if (typeof clipboard.writeText !== 'function') throw error
    await clipboard.writeText(text)
  }
}

export async function readAsyncClipboard(
  window: (Window & typeof globalThis) | null,
  clipboard: Clipboard,
): Promise<ClipboardReadPayload | null> {
  if (!window) return null
  if (typeof clipboard.read === 'function') {
    try {
      const payload = await readClipboardItems(window, clipboard)
      if (payload) return payload
    } catch (error) {
      if (typeof clipboard.readText !== 'function') throw error
    }
  }
  if (typeof clipboard.readText !== 'function') return null
  return clipboardPayloadFromItems(new Map([['text/plain', await clipboard.readText()]]), [])
}

async function readClipboardItems(
  window: Window & typeof globalThis,
  clipboard: Clipboard,
): Promise<ClipboardReadPayload | null> {
  const items = await clipboard.read()
  const values = new Map<string, string>()
  const files: File[] = []
  const FileCtor = window.File ?? globalThis.File
  let metadataHtml: string | null = null
  for (const item of items) {
    const html = await readClipboardItem(item, values, files, FileCtor)
    metadataHtml ??= html
  }
  if (values.size === 0 && files.length === 0) return null
  return clipboardPayloadFromItems(values, files, metadataHtml)
}

async function readClipboardItem(
  item: ClipboardItem,
  values: Map<string, string>,
  files: File[],
  FileCtor: typeof File,
): Promise<string | null> {
  const carriesPlain = !values.has('text/plain') && item.types.includes('text/plain')
  let metadataHtml: string | null = null
  for (const rawType of item.types) {
    const type = rawType.startsWith('web ') ? rawType.slice(4) : rawType
    if (type === CLIPBOARD_METADATA_TYPE && !carriesPlain) continue
    const metadataType = carriesPlain && rawType === 'text/html'
    const isText = type.startsWith('text/') || type === CLIPBOARD_METADATA_TYPE
    if (isText && values.has(type) && !metadataType) continue
    const blob = await item.getType(rawType)
    if (isText) {
      const value = await readClipboardTextBlob(blob)
      if (!values.has(type)) values.set(type, value)
      if (metadataType) metadataHtml = value
      continue
    }
    if (typeof FileCtor === 'function')
      files.push(new FileCtor([blob], clipboardFilenameForType(type), { type }))
  }
  return metadataHtml
}

/**
 * Decodes clipboard text blobs without UTF-8 BOM stripping so leading U+FEFF characters survive
 * Async Clipboard paste in browsers where `Blob.prototype.text()` strips a leading BOM.
 */
async function readClipboardTextBlob(blob: Blob): Promise<string> {
  if (typeof blob.arrayBuffer === 'function' && typeof TextDecoder === 'function') {
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await blob.arrayBuffer())
  }
  return blob.text()
}

function clipboardFilenameForType(type: string): string {
  const subtype =
    type
      .split('/')[1]
      ?.split(';')[0]
      ?.replace(/[^a-z0-9.+-]/giu, '') || 'bin'
  const extension = subtype === 'jpeg' ? 'jpg' : subtype
  return `clipboard.${extension}`
}

function clipboardPayloadFromItems(
  values: ReadonlyMap<string, string>,
  files: readonly File[],
  metadataHtml: string | null = null,
): ClipboardReadPayload {
  return readClipboardPayload(
    {
      files,
      getData: (format) => values.get(format) ?? '',
      types: Array.from(values.keys()).concat(files.length > 0 ? ['Files'] : []),
    },
    metadataHtml,
  )
}
