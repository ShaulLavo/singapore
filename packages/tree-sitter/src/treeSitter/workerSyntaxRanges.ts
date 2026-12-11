import type { Tree, Node, Range as TreeSitterRange } from 'web-tree-sitter'
import type { TreeSitterSyntaxRange, TreeSitterDegradedState, TreeSitterEditRequest } from './types'
import type { ParsedLayer } from './parsedDocument'

export const treeChangedRanges = (oldTree: Tree, newTree: Tree): TreeSitterSyntaxRange[] =>
  oldTree
    .getChangedRanges(newTree)
    .map((range) => ({ startIndex: range.startIndex, endIndex: range.endIndex }))

// Changed ranges miss structure that moved without its first node changing: deleting a fence's
// opening leaves the heading it becomes as the only change, and the fence's content turns into a
// paragraph unreported. Each range grows to the smallest named node holding it in either tree.
// When that node is the root and every injection match stays inside one root child, the range
// grows to the root children it touches instead: a range across two top-level statements would
// otherwise rescan the whole document.
export const enclosingRanges = (
  ranges: readonly TreeSitterSyntaxRange[],
  trees: readonly Tree[],
  matchesStayInRootChildren = false,
): TreeSitterSyntaxRange[] =>
  ranges.map((range) => {
    let { startIndex, endIndex } = range
    for (const tree of trees) {
      const span = enclosingSpan(tree.rootNode, range, matchesStayInRootChildren)
      if (!span) continue
      startIndex = Math.min(startIndex, span.startIndex)
      endIndex = Math.max(endIndex, span.endIndex)
    }
    return { startIndex, endIndex }
  })

const enclosingSpan = (
  root: Node,
  range: TreeSitterSyntaxRange,
  matchesStayInRootChildren: boolean,
): TreeSitterSyntaxRange | null => {
  const node = root.namedDescendantForIndex(range.startIndex, range.endIndex)
  if (!node) return null
  if (!matchesStayInRootChildren || node.id !== root.id) return node
  const first = root.firstChildForIndex(range.startIndex)
  if (!first) return null
  const last = root.firstChildForIndex(Math.max(range.startIndex, range.endIndex - 1)) ?? first
  return { startIndex: first.startIndex, endIndex: Math.max(range.endIndex, last.endIndex) }
}

export const enclosingRootChildren = (
  ranges: readonly TreeSitterSyntaxRange[],
  trees: readonly Tree[],
): TreeSitterSyntaxRange[] =>
  ranges.map((range) => {
    let { startIndex, endIndex } = range
    for (const tree of trees) {
      const root = tree.rootNode
      const first = root.firstChildForIndex(range.startIndex)
      if (!first) {
        const tail = root.lastChild
        if (tail) {
          startIndex = Math.min(startIndex, tail.startIndex)
          endIndex = Math.max(endIndex, tail.endIndex)
        } else {
          startIndex = 0
          endIndex = Math.max(endIndex, root.endIndex)
        }
        continue
      }
      const last =
        root.firstChildForIndex(Math.max(range.startIndex, range.endIndex - 1)) ??
        root.lastChild ??
        first
      startIndex = Math.min(startIndex, first.startIndex)
      endIndex = Math.max(endIndex, last.endIndex)
    }
    return { startIndex, endIndex }
  })

export const mergeWorkerSyntaxRanges = (
  ranges: readonly TreeSitterSyntaxRange[],
  length: number,
): TreeSitterSyntaxRange[] => {
  const clamped: TreeSitterSyntaxRange[] = []
  for (const range of ranges) {
    const startIndex = Math.max(0, Math.min(range.startIndex, length))
    const endIndex = Math.max(startIndex, Math.min(range.endIndex, length))
    if (endIndex > startIndex) clamped.push({ startIndex, endIndex })
  }
  clamped.sort(
    (left, right) => left.startIndex - right.startIndex || left.endIndex - right.endIndex,
  )
  const merged: TreeSitterSyntaxRange[] = []
  for (const current of clamped) {
    const previous = merged.at(-1)
    if (!previous || current.startIndex > previous.endIndex) {
      merged.push(current)
      continue
    }
    merged[merged.length - 1] = {
      startIndex: previous.startIndex,
      endIndex: Math.max(previous.endIndex, current.endIndex),
    }
  }
  return merged
}

export const sameDegradedStates = (
  left: readonly TreeSitterDegradedState[],
  right: readonly TreeSitterDegradedState[],
): boolean =>
  left.length === right.length &&
  left.every(
    (entry, index) =>
      entry.kind === right[index]?.kind &&
      entry.phase === right[index]?.phase &&
      entry.message === right[index]?.message,
  )

/** Each edit's inserted text in the final document, widened by one unit to catch adjacency. */
export const editedRanges = (
  edits: readonly TreeSitterEditRequest['inputEdits'][number][],
  length: number,
): TreeSitterSyntaxRange[] => {
  const ranges: TreeSitterSyntaxRange[] = []
  for (const edit of edits) {
    for (let index = 0; index < ranges.length; index += 1) {
      ranges[index] = rangeAfterEdit(ranges[index]!, edit)
    }
    ranges.push({ startIndex: edit.startIndex, endIndex: edit.newEndIndex })
  }
  return ranges.map((range) => ({
    startIndex: Math.max(0, range.startIndex - 1),
    endIndex: Math.min(length, range.endIndex + 1),
  }))
}

const rangeAfterEdit = (
  range: TreeSitterSyntaxRange,
  edit: TreeSitterEditRequest['inputEdits'][number],
): TreeSitterSyntaxRange => ({
  startIndex: indexAfterEdit(range.startIndex, edit, edit.startIndex),
  endIndex: indexAfterEdit(range.endIndex, edit, edit.newEndIndex),
})

const indexAfterEdit = (
  index: number,
  edit: TreeSitterEditRequest['inputEdits'][number],
  inside: number,
): number => {
  if (index <= edit.startIndex) return index
  if (index >= edit.oldEndIndex) return index + edit.newEndIndex - edit.oldEndIndex
  return inside
}

export const rangeIntersectsChangedRanges = (
  range: Pick<TreeSitterRange, 'startIndex' | 'endIndex'>,
  changedRanges: readonly TreeSitterSyntaxRange[],
): boolean =>
  changedRanges.some((changedRange) => {
    return indexesIntersectRange(range.startIndex, range.endIndex, changedRange)
  })

export const rangesOverlap = (
  left: readonly TreeSitterRange[],
  right: readonly TreeSitterRange[],
): boolean =>
  left.some((a) => right.some((b) => a.startIndex < b.endIndex && b.startIndex < a.endIndex))

export const rangeForNode = (node: Node): TreeSitterRange => ({
  startIndex: node.startIndex,
  endIndex: node.endIndex,
  startPosition: node.startPosition,
  endPosition: node.endPosition,
})

export const sortRanges = (ranges: TreeSitterRange[]): TreeSitterRange[] => {
  ranges.sort((left, right) => left.startIndex - right.startIndex || left.endIndex - right.endIndex)
  return ranges
}

export const rangeSpan = (
  ranges: readonly TreeSitterRange[],
): Pick<TreeSitterRange, 'startIndex' | 'endIndex'> => ({
  startIndex: minRangeStartIndex(ranges),
  endIndex: maxRangeEndIndex(ranges),
})

export const normalizedSyntaxRange = (
  range: TreeSitterSyntaxRange,
  documentLength: number,
): TreeSitterSyntaxRange => {
  const startIndex = Math.max(0, Math.min(range.startIndex, documentLength))
  const endIndex = Math.max(startIndex, Math.min(range.endIndex, documentLength))
  return { startIndex, endIndex }
}

export const layerIntersectsSyntaxRange = (
  layer: ParsedLayer,
  range: TreeSitterSyntaxRange,
): boolean => {
  if (layer.kind === 'root') return true
  return layer.ranges.some((layerRange) =>
    indexesIntersectRange(layerRange.startIndex, layerRange.endIndex, range),
  )
}

export const indexesIntersectRange = (
  startIndex: number,
  endIndex: number,
  range: TreeSitterSyntaxRange,
): boolean => startIndex < range.endIndex && endIndex > range.startIndex

export const minRangeStartIndex = (ranges: readonly TreeSitterRange[]): number => {
  let result = Infinity
  for (const range of ranges) result = Math.min(result, range.startIndex)
  return result
}

export const maxRangeEndIndex = (ranges: readonly TreeSitterRange[]): number => {
  let result = -Infinity
  for (const range of ranges) result = Math.max(result, range.endIndex)
  return result
}
