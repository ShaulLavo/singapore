import {
  getPieceTreeSnapshot,
  EditorRegionMarkerClassifier,
  type EditorRegionMarker,
} from '@singapore-editor/core/internals'
import type { TextSnapshot, EditorFoldingRules } from '@singapore-editor/core'
import { createPieceTableWalker } from '@singapore-editor/textbuffer'

export const FOLD_FACT_BLOCK_SIZE = 128
export type FoldLineOwner = { readonly id: number }
export type FoldLineReference = { readonly owner: FoldLineOwner; readonly slot: number }
// Ordinary rows need only their indentation. The snapshot already indexes line endings.
export type FoldLineFact =
  | number
  | { readonly indent: number; readonly marker: NonNullable<EditorRegionMarker> }
export type FoldFactBlock = {
  readonly owner: FoldLineOwner
  readonly startSlot: number
  readonly facts: readonly FoldLineFact[]
}

let ownerSequence = 0

function nextFoldLineOwner(): FoldLineOwner {
  ownerSequence += 1
  return { id: ownerSequence }
}

export function createFoldFactBlock(
  facts: readonly FoldLineFact[],
  owner: FoldLineOwner = nextFoldLineOwner(),
  startSlot = 0,
): FoldFactBlock {
  return { owner, startSlot, facts }
}

export function sliceFoldFactBlock(
  block: FoldFactBlock,
  start: number,
  end: number,
): FoldFactBlock {
  if (start === 0 && end === block.facts.length) return block
  return createFoldFactBlock(block.facts.slice(start, end), block.owner, block.startSlot + start)
}

export function foldLineReference(block: FoldFactBlock, index: number): FoldLineReference {
  return { owner: block.owner, slot: block.startSlot + index }
}

export function sameFoldLine(left: FoldLineReference, right: FoldLineReference): boolean {
  return left.owner === right.owner && left.slot === right.slot
}

export function sameFoldFacts(left: FoldLineFact, right: FoldLineFact): boolean {
  if (typeof left === 'number' || typeof right === 'number') return left === right
  return left.indent === right.indent && left.marker === right.marker
}

type SnapshotCursor = { next(): number; seek(offset: number): void }
type BorrowedChunk = { readonly text: string; readonly start: number; readonly end: number }

function snapshotCursor(snapshot: TextSnapshot): SnapshotCursor {
  const tree = getPieceTreeSnapshot(snapshot)
  if (tree) return createPieceTableWalker(tree)
  const chunks: BorrowedChunk[] = []
  snapshot.forEachTextChunk((text, start, end) => chunks.push({ text, start, end }))
  let chunkIndex = 0
  let position = 0
  return {
    next() {
      const chunk = chunks[chunkIndex]
      if (!chunk) return -1
      const code = chunk.text.charCodeAt(position++)
      if (position === chunk.text.length) {
        chunkIndex += 1
        position = 0
      }
      return code
    },
    seek(offset) {
      chunkIndex = firstChunkAfter(chunks, offset)
      position = offset - (chunks[chunkIndex]?.start ?? offset)
    },
  }
}

function firstChunkAfter(chunks: readonly BorrowedChunk[], offset: number): number {
  let low = 0
  let high = chunks.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (chunks[middle]!.end > offset) high = middle
    else low = middle + 1
  }
  return low
}

/** Seek past line bodies and resume long indentation or marker prefixes across slices. */
export class FoldFactReader {
  private readonly cursor: SnapshotCursor
  private readonly openers: Set<number>
  private marker: EditorRegionMarkerClassifier | null = null
  private row = -1
  private column = 0
  codeUnitsRead = 0

  constructor(
    private readonly snapshot: TextSnapshot,
    private readonly rules: EditorFoldingRules,
    private readonly tabSize: number,
  ) {
    this.cursor = snapshotCursor(snapshot)
    this.openers = new Set(rules.regionMarkers.openers.map((opener) => opener.charCodeAt(0)))
  }

  next(row: number, budget: number): FoldLineFact | null {
    if (this.row !== row) {
      this.row = row
      this.cursor.seek(this.snapshot.lineStart(row))
      this.marker = null
      this.column = 0
    }
    const end = this.codeUnitsRead + budget
    while (this.codeUnitsRead < end) {
      const code = this.cursor.next()
      if (code === -1) return this.finish()
      this.codeUnitsRead += 1
      if (code === 10) return this.finish()
      if (!this.marker && this.indent(code)) continue
      if (!this.marker && code > 32 && code < 127 && !this.openers.has(code)) return this.column
      this.marker ??= new EditorRegionMarkerClassifier(this.rules.regionMarkers)
      this.marker.push(code)
      if (this.marker.done) return this.finish()
    }
    return null
  }

  private indent(code: number): boolean {
    if (code === 32) {
      this.column += 1
      return true
    }
    if (code !== 9) return false
    this.column += this.tabSize - (this.column % this.tabSize)
    return true
  }

  private finish(): FoldLineFact {
    if (!this.marker) return -1
    const marker = this.marker.finish()
    return marker ? { indent: this.column, marker } : this.column
  }
}
