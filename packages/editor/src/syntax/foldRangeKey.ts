import type { FoldRange } from '@singapore-editor/core'

/**
 * Distinguishes one fold from its siblings within a single set of ranges. Every reparse renumbers
 * the offsets, so this is a per-generation label and never a durable identity for a region.
 */
export function foldRangeKey(fold: FoldRange): string {
  return `${fold.languageId ?? 'plain'}:${fold.type}:${fold.startIndex}:${fold.endIndex}`
}
