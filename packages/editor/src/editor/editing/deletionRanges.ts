import type {
  DocumentSessionEditSelection,
  TextOffsetRange as OffsetRange,
} from '@singapore-editor/core'

export function collapseSelectionsAfterRanges(
  ranges: readonly OffsetRange[],
): readonly DocumentSessionEditSelection[] {
  let delta = 0
  const selections: DocumentSessionEditSelection[] = []

  for (const range of ranges) {
    const offset = range.start + delta
    selections.push({ anchor: offset, affinity: 'after', head: offset })
    delta -= range.end - range.start
  }

  return selections
}

export function mergeOffsetRanges(ranges: OffsetRange[]): readonly OffsetRange[] {
  ranges.sort((left, right) => left.start - right.start || left.end - right.end)
  const merged: OffsetRange[] = []

  for (const range of ranges) {
    const previous = merged[merged.length - 1]
    if (!previous || range.start > previous.end) {
      merged.push(range)
      continue
    }

    merged[merged.length - 1] = {
      start: previous.start,
      end: Math.max(previous.end, range.end),
    }
  }

  return merged
}
