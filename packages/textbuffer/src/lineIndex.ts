import type { PieceBufferLineIndex, LineBreakPages, LineBreakPage } from './pieceTableTypes'

// Index by UTF-16 position so even a megabyte-long line needs a bounded lookup.
// The small cache covers adjacent lines, the selection and both viewport edges.
const BLOCK = 4096
const GROUP = 16
const CACHE_SLOTS = 8

function cacheSlot(size: number): LineBreakPage {
  return { block: -1, first: 0, loaded: 0, offsets: new Uint16Array(size) }
}

// A position lookup only needs the first newline at or past the requested
// position. A subsequent row lookup can continue filling the same page.
function pageAt(pages: LineBreakPages, block: number, first: number, until = BLOCK): LineBreakPage {
  let slot = pages.cursor
  if (slot.block !== block) {
    slot = pages.slots[block % pages.slots.length]!
    if (slot.block !== block) resetSlot(pages, slot, block, first)
    pages.cursor = slot
  }
  const count = pages.counts[block]!
  if (slot.loaded === count || pages.source === undefined) return slot
  const base = block * BLOCK
  let at = slot.loaded ? slot.offsets[slot.loaded - 1]! : -1
  while (slot.loaded < count && at < until) {
    at = pages.source.indexOf('\n', base + at + 1) - base
    slot.offsets[slot.loaded++] = at
  }
  return slot
}

function resetSlot(pages: LineBreakPages, slot: LineBreakPage, block: number, first: number): void {
  slot.block = block
  slot.first = first
  slot.loaded = 0
  if (!pages.offsets) return
  slot.offsets = pages.offsets[block]!
  slot.loaded = slot.offsets.length
}

function expand(pages: LineBreakPages, count: number): Uint32Array {
  const offsets = new Uint32Array(count)
  let pos = 0
  for (let block = 0; block < pages.counts.length; block++) {
    const page = pageAt(pages, block, pos)
    for (let i = 0; i < page.loaded; i++) offsets[pos++] = block * BLOCK + page.offsets[i]!
  }
  return offsets
}

// Direct users of the legacy flat array get stable, owned offsets. Keep the
// directory out of object copies so they cannot also retain the original text.
function pagedIndex(
  pages: LineBreakPages,
  count: number,
  scannedLength: number,
): PieceBufferLineIndex {
  const index: PieceBufferLineIndex = {
    count,
    scannedLength,
    get offsets() {
      const offsets = expand(pages, count)
      Object.defineProperty(this, 'offsets', { value: offsets, writable: true })
      Reflect.deleteProperty(this, 'pages')
      return offsets
    },
  }
  return Object.defineProperty(index, 'pages', { value: pages, configurable: true })
}

// Per-block counts fit in one byte for most sources. The group ends are
// absolute newline counts, including empty groups crossed by very long lines.
export function originalLineIndex(text: string): PieceBufferLineIndex {
  let counts: Uint8Array | Uint16Array = new Uint8Array(Math.ceil(text.length / BLOCK))
  const ends = new Uint32Array(Math.ceil(counts.length / GROUP))
  let maximum = 0
  let count = 0
  let at = text.indexOf('\n')
  for (let block = 0; block < counts.length; block++) {
    let found = 0
    const limit = (block + 1) * BLOCK
    while (at !== -1 && at < limit) {
      found++
      at = text.indexOf('\n', at + 1)
    }
    if (found > 255 && maximum <= 255) counts = new Uint16Array(counts)
    if (found > maximum) maximum = found
    count += found
    counts[block] = found
    ends[Math.floor(block / GROUP)] = count
  }
  const size = Math.min(CACHE_SLOTS, counts.length)
  const slots = Array.from({ length: size }, () => cacheSlot(maximum))
  const byteLength =
    ends.byteLength + counts.byteLength + maximum * size * Uint16Array.BYTES_PER_ELEMENT
  return pagedIndex(
    { counts, ends, source: text, slots, cursor: slots[0]!, byteLength },
    count,
    text.length,
  )
}

function matches(page: Uint16Array, relative: Uint16Array, count: number): boolean {
  if (page.length !== count) return false
  for (let i = 0; i < count; i++) {
    if (page[i] !== relative[i]) return false
  }
  return true
}

// Full offsets must survive reclamation of the source. Materialize a block per
// step and share identical lists after comparing all offsets. No source string
// is reachable from the returned directory.
export function* detachLineIndex(
  index: PieceBufferLineIndex,
): Generator<void, PieceBufferLineIndex> {
  const pages = index.pages
  if (!pages || pages.source === undefined) return index
  const offsets: Uint16Array[] = []
  const { counts, ends } = pages
  const candidates = new Map<number, Uint16Array>()
  let pos = 0
  let byteLength = ends.byteLength + counts.byteLength
  for (let block = 0; block < counts.length; block++) {
    const count = counts[block]!
    const relative = pageAt(pages, block, pos).offsets
    const key = count * BLOCK + (count ? relative[0]! : 0)
    let page = candidates.get(key)
    if (!page || !matches(page, relative, count)) {
      page = relative.slice(0, count)
      candidates.set(key, page)
      byteLength += page.byteLength
    }
    offsets.push(page)
    pos += count
    yield
  }
  const cursor = cacheSlot(0)
  return pagedIndex(
    { counts, ends, offsets, slots: [cursor], cursor, byteLength },
    index.count,
    index.scannedLength,
  )
}

function lowerBound(
  values: Uint32Array | Uint16Array,
  target: number,
  low: number,
  high: number,
): number {
  while (low < high) {
    const mid = (low + high) >>> 1
    if (values[mid]! < target) low = mid + 1
    else high = mid
  }
  return low
}

export function lineBreakOffset(index: PieceBufferLineIndex, ordinal: number): number {
  const pages = index.pages
  if (!pages) return index.offsets[ordinal]!
  const cursor = pages.cursor
  if (ordinal >= cursor.first && ordinal < cursor.first + cursor.loaded)
    return cursor.block * BLOCK + cursor.offsets[ordinal - cursor.first]!
  const group = lowerBound(pages.ends, ordinal + 1, 0, pages.ends.length)
  let local = ordinal - (group ? pages.ends[group - 1]! : 0)
  let block = group * GROUP
  while (local >= pages.counts[block]!) local -= pages.counts[block++]!
  return block * BLOCK + pageAt(pages, block, ordinal - local).offsets[local]!
}

export function firstLineBreakAtOrAfter(
  index: PieceBufferLineIndex,
  target: number,
  low = 0,
  high = index.count,
): number {
  if (low >= high || target <= 0) return low
  if (target >= index.scannedLength) return high
  const pages = index.pages
  if (!pages) return lowerBound(index.offsets, target, low, high)
  const block = Math.floor(target / BLOCK)
  let before = pages.cursor.first
  if (block !== pages.cursor.block) {
    const group = Math.floor(block / GROUP)
    before = group ? pages.ends[group - 1]! : 0
    for (let i = group * GROUP; i < block; i++) before += pages.counts[i]!
  }
  if (before >= high) return high
  if (before + pages.counts[block]! <= low) return low
  const within = target - block * BLOCK
  const page = pageAt(pages, block, before, within)
  const offset = lowerBound(page.offsets, within, 0, page.loaded)
  return Math.max(low, Math.min(high, before + offset))
}
