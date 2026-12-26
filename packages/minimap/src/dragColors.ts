import { rgbaEquals } from './color'
import type { RGBA8 } from './types'

const runs = /[\p{L}\p{N}_$]+|\s+|./gu

function key(run: string): string {
  return /^[0-9]/.test(run) ? '0' : run
}

// The minimap shows more rows than the editor prepares for a drag. Reuse
// unambiguous colors from this frame only, without creating syntax tokens.
export class DragColors {
  readonly #colors = new Map<string, RGBA8 | null>()

  sample(text: string, color: RGBA8): void {
    for (const run of text.match(runs) ?? []) {
      if (/^\s/.test(run)) continue
      const id = key(run)
      const previous = this.#colors.get(id)
      if (previous === undefined) this.#colors.set(id, color)
      if (previous && !rgbaEquals(previous, color)) this.#colors.set(id, null)
    }
  }

  paint(text: string, fallback: RGBA8, visit: (run: string, color: RGBA8) => boolean): void {
    for (const run of text.match(runs) ?? []) {
      if (!visit(run, this.#colors.get(key(run)) ?? fallback)) return
    }
  }
}
