import type { TextOffsetRange } from '@singapore-editor/core'

/**
 * Ranges the document keeps in step with its own text.
 *
 * A contribution that holds a span across edits it does not control — the region a find is scoped
 * to, matches painted while a re-search is still outstanding — would otherwise be reading offsets
 * the text has already moved out from under.
 */
export type EditorTrackedRanges = {
  /** Where the tracked ranges now sit, without any whose text is gone. */
  resolve(): readonly TextOffsetRange[]
  /**
   * Stops following the ranges. Every edit follows a set until this call or a garbage collection, so
   * call it when a newer set takes the place of this one.
   */
  dispose(): void
}

export type EditorTextAnchor =
  | { readonly kind: 'point'; readonly offset: number; readonly bias: 'left' | 'right' }
  | {
      readonly kind: 'range'
      readonly start: number
      readonly end: number
      readonly startBias: 'left' | 'right'
      readonly endBias: 'left' | 'right'
    }

export type EditorTrackedPoint = {
  resolve():
    | { readonly kind: 'live'; readonly offset: number }
    | { readonly kind: 'deleted' }
    | null
}
