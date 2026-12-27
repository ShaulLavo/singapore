import type { EditorSyntaxRange, PackedEditorTokens } from '@singapore-editor/core'
import { styles } from './kinds'

export type StringForm = 'regex' | 'template-literal'

/** Scope-aware sinks need the leaves of compound captures before adjacent colors merge. */
export type TokenSink = {
  readonly scopes?: boolean
  add(start: number, end: number, kind: number, form?: StringForm): void
  symbol?(start: number, end: number, scope: string, previous: string): void
}

// One allocation holds three columns. A cached block can be clipped into the
// viewport without creating a token store or converting its runs into objects.
export class Runs {
  #count = 0
  #capacity: number
  #data: Uint32Array<ArrayBuffer>

  constructor(length: number) {
    this.#capacity = Math.max(16, Math.min(4096, length >>> 2))
    this.#data = new Uint32Array(3 * this.#capacity)
  }

  #grow() {
    const cap = this.#capacity
    const data = new Uint32Array(6 * cap)
    for (let offset = 0; offset < this.#data.length; offset += cap) {
      data.set(this.#data.subarray(offset, offset + cap), offset * 2)
    }
    this.#data = data
    this.#capacity *= 2
  }

  add(start: number, end: number, id: number): void {
    if (id < 0 || end <= start) return
    const i = this.#count
    if (i === this.#capacity) this.#grow()
    const cap = this.#capacity
    const data = this.#data
    if (i && data[cap + i - 1] === start && data[2 * cap + i - 1] === id) {
      data[cap + i - 1] = end
      return
    }
    data[i] = start
    data[cap + i] = end
    data[2 * cap + i] = id
    this.#count++
  }

  // Blocks already stop at the right edge of the window. Only the first
  // visible run can need clipping or merge with the preceding block.
  append(block: Runs, offset: number, from: number) {
    const data = block.#data
    const cap = block.#capacity
    let i = 0
    while (i < block.#count && offset + data[cap + i]! <= from) i++
    if (i === block.#count) return
    this.add(Math.max(from, offset + data[i]!), offset + data[cap + i]!, data[2 * cap + i]!)
    i++
    while (this.#count + block.#count - i > this.#capacity) this.#grow()
    const out = this.#data
    const width = this.#capacity
    let j = this.#count
    for (; i < block.#count; i++, j++) {
      out[j] = offset + data[i]!
      out[width + j] = offset + data[cap + i]!
      out[2 * width + j] = data[2 * cap + i]!
    }
    this.#count = j
  }

  /** Intersect sorted runs and disjoint gaps in a single forward pass. */
  clip(ranges: readonly EditorSyntaxRange[]) {
    const result = new Runs(this.#count)
    const data = this.#data
    const cap = this.#capacity
    let i = 0
    for (const { startIndex, endIndex } of ranges) {
      while (i < this.#count && data[cap + i]! <= startIndex) i++
      if (i === this.#count) break
      while (i < this.#count && data[i]! < endIndex) {
        const end = data[cap + i]!
        result.add(Math.max(startIndex, data[i]!), Math.min(endIndex, end), data[2 * cap + i]!)
        if (end > endIndex) break
        i++
      }
    }
    return result
  }

  finish(palette: PackedEditorTokens['styles'] = styles): PackedEditorTokens {
    const cap = this.#capacity
    const n = this.#count
    return {
      starts: this.#data.subarray(0, n),
      ends: this.#data.subarray(cap, cap + n),
      styleIds: this.#data.subarray(2 * cap, 2 * cap + n),
      sortedByStart: true,
      monotonicEnd: true,
      nonOverlapping: true,
      styles: palette,
    }
  }
}
