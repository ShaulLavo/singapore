import type { ClipboardPayload } from './clipboardEdits'
import { CLIPBOARD_METADATA_TYPE, rememberClipboardPayload } from '../editing/clipboardMetadata'

export function asyncClipboard(
  window: (Window & typeof globalThis) | null,
  action: 'copy' | 'cut' | 'paste',
): Clipboard | null {
  const clipboard = window?.navigator.clipboard
  if (!clipboard) return null
  if (action === 'paste') {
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
  const html = action === 'copy' ? richTextHtml() : null
  // Chromium decodes text/plain Blobs in ClipboardItem with BOM stripping, which silently drops
  // a leading U+FEFF. Use writeText directly when no HTML is needed or a leading BOM must survive.
  const preferClipboardItem =
    (html !== null && !payload.text.startsWith('\uFEFF')) ||
    typeof clipboard.writeText !== 'function'
  if (
    preferClipboardItem &&
    typeof clipboard.write === 'function' &&
    typeof ClipboardItemCtor === 'function' &&
    typeof BlobCtor === 'function'
  ) {
    const items: Record<string, Blob> = {
      'text/plain': new BlobCtor([payload.text], { type: 'text/plain' }),
    }
    if (html) items['text/html'] = new BlobCtor([html], { type: 'text/html' })
    try {
      await clipboard.write([new ClipboardItemCtor(items)])
      rememberClipboardPayload(payload.text, payload.metadata)
      return
    } catch (error) {
      if (typeof clipboard.writeText !== 'function') throw error
    }
  }
  await clipboard.writeText(payload.text)
  rememberClipboardPayload(payload.text, payload.metadata)
}

export async function readAsyncClipboard(
  window: (Window & typeof globalThis) | null,
  clipboard: Clipboard,
): Promise<DataTransfer | null> {
  if (!window) return null
  if (typeof clipboard.read === 'function') {
    try {
      const transfer = await readClipboardItems(window, clipboard)
      if (transfer) return transfer
    } catch (error) {
      if (typeof clipboard.readText !== 'function') throw error
    }
  }
  const text = await clipboard.readText()
  return createClipboardDataTransfer(window, new Map([['text/plain', text]]), [])
}

async function readClipboardItems(
  window: Window & typeof globalThis,
  clipboard: Clipboard,
): Promise<DataTransfer | null> {
  const items = await clipboard.read()
  const values = new Map<string, string>()
  const files: File[] = []
  const FileCtor = window.File ?? globalThis.File
  for (const item of items) await readClipboardItem(item, values, files, FileCtor)
  if (values.size === 0 && files.length === 0) return null
  return createClipboardDataTransfer(window, values, files)
}

async function readClipboardItem(
  item: ClipboardItem,
  values: Map<string, string>,
  files: File[],
  FileCtor: typeof File,
): Promise<void> {
  for (const rawType of item.types) {
    const blob = await item.getType(rawType)
    const type = rawType.startsWith('web ') ? rawType.slice(4) : rawType
    const isText = type.startsWith('text/') || type === CLIPBOARD_METADATA_TYPE
    if (isText && !values.has(type)) values.set(type, await readClipboardTextBlob(blob))
    if (!isText && typeof FileCtor === 'function') {
      files.push(new FileCtor([blob], clipboardFilenameForType(type), { type }))
    }
  }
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

function createClipboardDataTransfer(
  window: Window & typeof globalThis,
  values: ReadonlyMap<string, string>,
  files: readonly File[],
): DataTransfer {
  if (typeof window.DataTransfer === 'function') {
    const transfer = new window.DataTransfer()
    for (const [type, value] of values) transfer.setData(type, value)
    if (files.length === 0 || addClipboardFiles(transfer, files)) return transfer
  }
  const map = new Map(values)
  return {
    files,
    getData: (format: string): string => map.get(format) ?? '',
    setData: (format: string, value: string): void => {
      map.set(format, value)
    },
    get types(): readonly string[] {
      return Array.from(map.keys()).concat(files.length > 0 ? ['Files'] : [])
    },
  } as unknown as DataTransfer
}

function addClipboardFiles(transfer: DataTransfer, files: readonly File[]): boolean {
  if (typeof transfer.items?.add !== 'function') return false
  try {
    for (const file of files) transfer.items.add(file)
    return transfer.files.length === files.length && transfer.types.includes('Files')
  } catch {
    return false
  }
}

export function createSyntheticPasteEvent(
  window: Window & typeof globalThis,
  transfer: DataTransfer,
): ClipboardEvent {
  if (typeof window.ClipboardEvent === 'function') {
    try {
      const event = new window.ClipboardEvent('paste', { clipboardData: transfer })
      if (event.clipboardData === transfer) return event
    } catch {
      // Fall through when the environment's ClipboardEvent constructor rejects non-native transfers.
    }
  }
  const event = new window.Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
  Object.defineProperty(event, 'clipboardData', { configurable: true, value: transfer })
  return event
}
