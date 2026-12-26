import { SyntaxRangeCoverage, EditorSyntaxLoadSource, HistorySource } from './syntaxRangeKinds'
import {
  createEmptySyntaxResult,
  EditorTokenStore,
  isTerminalIncompleteSyntaxResult,
  type DocumentTextSnapshot,
  type EditorSyntaxRange,
} from '@singapore-editor/core'
import {
  appendCachedSyntaxRange,
  intersectSyntaxRanges,
  mergeTokensOnStrips,
  subtractSyntaxRanges,
  syntaxRangeCoverage,
  syntaxRangeListsIntersect,
} from '@singapore-editor/core/internals'
import { type CachedSyntaxRangeEntry } from './syntaxRangeCache'

const MAX_RECENT_BYTES = 8 * 1024 * 1024
const MAX_RECENT_ENTRIES = 64
const PAGE_LENGTH = 16_384

type ColorPage = {
  readonly ranges: readonly EditorSyntaxRange[]
  readonly tokens: EditorTokenStore
}

function pageStart(offset: number): number {
  return Math.floor(offset / PAGE_LENGTH) * PAGE_LENGTH
}

// Saved colors can paint immediately. Only a complete query supplies structural facts.
function colorEntry(
  snapshot: DocumentTextSnapshot,
  page: ColorPage,
  owned: readonly EditorSyntaxRange[],
): CachedSyntaxRangeEntry {
  const range = { startIndex: owned[0]!.startIndex, endIndex: owned.at(-1)!.endIndex }
  const result = { ...createEmptySyntaxResult({ requestedRanges: owned }), tokens: page.tokens }
  return {
    range,
    snapshot,
    result,
    tokens: result.tokens,
    tokensOnly: true,
    firstRows: false,
    source: HistorySource,
    copyEligible: true,
    tokenOwnedRanges: owned,
    scopeOwnedRanges: [],
    folds: result.folds,
    brackets: result.brackets,
    injections: result.injections,
    captures: result.captures,
  }
}

// Charge full backing buffers, even for a slice. Object sizes vary between engines.
function estimatedBytes(entry: CachedSyntaxRangeEntry): number {
  const { result, tokens } = entry
  const packed = EditorTokenStore.inspectRetention([tokens])
  const objects =
    entry.brackets.length +
    entry.folds.length +
    entry.captures.length +
    entry.injections.length +
    result.errors.length +
    entry.tokenOwnedRanges.length +
    tokens.styles.length +
    packed.segmentCount +
    (Array.isArray(result.tokens) ? result.tokens.length : 0)
  const records = result.records
  let bytes = packed.backingBytes + (records?.data.buffer.byteLength ?? 0) + objects * 96 + 512
  for (const link of records?.linkTargets ?? []) bytes += 96 + link.url.length * 2
  return bytes
}

// Store displayed colors independently of the LRU for complete syntax answers.
export class RecentSyntaxRanges {
  #snapshot: DocumentTextSnapshot | null = null
  #entries: { entry: CachedSyntaxRangeEntry; bytes: number }[] = []
  #bytes = 0
  readonly #colors = new Map<number, ColorPage>()

  clear(): void {
    this.#snapshot = null
    this.#colors.clear()
    this.#entries.length = 0
    this.#bytes = 0
  }

  rememberDisplayed(
    snapshot: DocumentTextSnapshot,
    mounted: readonly EditorSyntaxRange[],
    entries: readonly CachedSyntaxRangeEntry[],
  ): void {
    if (this.#snapshot !== null && this.#snapshot !== snapshot) this.clear()
    this.#snapshot = snapshot
    if (mounted.length === 0) return
    for (const entry of entries) {
      if (entry.snapshot !== snapshot || entry.source === HistorySource) continue
      if (isTerminalIncompleteSyntaxResult(entry.result)) continue
      for (const range of intersectSyntaxRanges(entry.tokenOwnedRanges, mounted)) {
        this.#saveColors(entry.tokens, range)
      }
    }
  }

  rememberComplete(entry: CachedSyntaxRangeEntry): boolean {
    if (entry.snapshot !== this.#snapshot || entry.tokensOnly || !entry.copyEligible) return false
    if (
      entry.source === EditorSyntaxLoadSource.prefetch ||
      entry.result.degraded !== null ||
      entry.tokenOwnedRanges.length === 0
    )
      return false
    const bytes = estimatedBytes(entry)
    if (bytes > MAX_RECENT_BYTES) return false
    this.#entries.push({ entry, bytes })
    this.#bytes += bytes
    while (this.#bytes > MAX_RECENT_BYTES || this.#entries.length > MAX_RECENT_ENTRIES) {
      this.#bytes -= this.#entries.shift()!.bytes
    }
    return true
  }

  covers(snapshot: DocumentTextSnapshot, range: EditorSyntaxRange): boolean {
    if (this.#snapshot !== snapshot) return false
    if (this.#pagesCover(range)) return true
    // A prepared screen lives in the answer cache until it is first displayed.
    return this.#entries.some(
      ({ entry }) =>
        syntaxRangeCoverage(range, entry.tokenOwnedRanges) === SyntaxRangeCoverage.full,
    )
  }

  #pagesCover(range: EditorSyntaxRange): boolean {
    for (let start = pageStart(range.startIndex); start < range.endIndex; start += PAGE_LENGTH) {
      const page = this.#colors.get(start)
      if (!page) return false
      const part = {
        startIndex: Math.max(range.startIndex, start),
        endIndex: Math.min(range.endIndex, start + PAGE_LENGTH),
      }
      if (syntaxRangeCoverage(part, page.ranges) !== SyntaxRangeCoverage.full) return false
    }
    return true
  }

  #saveColors(tokens: EditorTokenStore, range: EditorSyntaxRange): void {
    for (let start = pageStart(range.startIndex); start < range.endIndex; start += PAGE_LENGTH) {
      this.#savePage(start, tokens, {
        startIndex: Math.max(start, range.startIndex),
        endIndex: Math.min(start + PAGE_LENGTH, range.endIndex),
      })
    }
  }

  #savePage(start: number, tokens: EditorTokenStore, range: EditorSyntaxRange): void {
    const previous = this.#colors.get(start)
    const ranges = previous?.ranges ?? []
    // A later answer may recolor provisional tokens or remove them entirely.
    const merged = mergeTokensOnStrips(previous?.tokens ?? EditorTokenStore.empty(), tokens, [
      range,
    ])
    if (merged.length === 0) {
      this.#colors.delete(start)
      return
    }
    this.#colors.set(start, {
      ranges: appendCachedSyntaxRange(ranges, range),
      // A surviving slice can pin an entire replaced window. Keep only this page's live spans.
      tokens: EditorTokenStore.fromPacked(merged.toPacked()),
    })
  }

  take(
    snapshot: DocumentTextSnapshot,
    shown: readonly EditorSyntaxRange[],
    active: readonly CachedSyntaxRangeEntry[],
  ): CachedSyntaxRangeEntry[] {
    if (snapshot !== this.#snapshot) return []
    const hits: CachedSyntaxRangeEntry[] = []
    let claimed: readonly EditorSyntaxRange[] | undefined
    for (let index = this.#entries.length - 1; index >= 0; index--) {
      const { entry, bytes } = this.#entries[index]!
      if (!syntaxRangeListsIntersect(entry.tokenOwnedRanges, shown)) continue
      // A newer answer may already cover part of this strip. Never overwrite it.
      claimed ??= active.flatMap((owner) => owner.tokenOwnedRanges)
      const owned = subtractSyntaxRanges(entry.tokenOwnedRanges, claimed)
      if (owned.length > 0 && !syntaxRangeListsIntersect(owned, shown)) continue
      this.#entries.splice(index, 1)
      this.#bytes -= bytes
      if (owned.length === 0) continue
      hits.push({ ...entry, tokenOwnedRanges: owned, scopeOwnedRanges: owned })
      claimed = claimed.concat(owned)
    }
    if (this.#colors.size === 0) return hits
    claimed ??= active.flatMap((owner) => owner.tokenOwnedRanges)
    for (const gap of subtractSyntaxRanges(shown, claimed)) {
      this.#restoreColors(snapshot, gap, hits)
    }
    return hits
  }

  #restoreColors(
    snapshot: DocumentTextSnapshot,
    gap: EditorSyntaxRange,
    hits: CachedSyntaxRangeEntry[],
  ): void {
    for (let start = pageStart(gap.startIndex); start < gap.endIndex; start += PAGE_LENGTH) {
      const page = this.#colors.get(start)
      if (!page) continue
      const owned = intersectSyntaxRanges(page.ranges, [gap])
      if (owned.length > 0) hits.push(colorEntry(snapshot, page, owned))
    }
  }
}
