import { MarkdownLanguage } from './types'
import { type ParsedDocument, type ParsedLayer, rootLayerForDocument } from './parsedDocument'
import type {
  TreeSitterSelectionRange,
  TreeSitterSelectionRequest,
  TreeSitterSelectionResult,
} from './types'
import { cachedDocumentForVersion } from './workerSnapshots'
import type { Tree, Node, Range as TreeSitterRange } from 'web-tree-sitter'

const markdownSelection = (
  document: ParsedDocument,
  range: TreeSitterSelectionRange,
): TreeSitterSelectionRange => {
  const fence = document.layers.find((layer) => layerContainsSelection(layer, range))
  if (fence) return expandedRangeAt(fence.tree.rootNode, range)
  const records = document.markdown!.decorations(range.startIndex, range.endIndex + 1)
  let best = { startIndex: 0, endIndex: document.size }
  for (let index = 0; index < records.length; index += 4) {
    const startIndex = records[index]!,
      endIndex = records[index + 1]!
    if (startIndex > range.startIndex || endIndex < range.endIndex) continue
    if (startIndex === range.startIndex && endIndex === range.endIndex) continue
    if (endIndex - startIndex < best.endIndex - best.startIndex) best = { startIndex, endIndex }
  }
  return best
}

export const selectDocument = async (
  request: TreeSitterSelectionRequest,
): Promise<TreeSitterSelectionResult> => {
  const cached = cachedDocumentForVersion(
    request.runtimeSessionId,
    request.languageId,
    request.snapshotVersion,
  )

  if (!cached) return staleSelectionResult(request)
  return {
    documentId: request.documentId,
    snapshotVersion: request.snapshotVersion,
    languageId: request.languageId,
    status: 'ok',
    ranges: request.ranges.map((range) => {
      if (cached.languageId === MarkdownLanguage.markdown) return markdownSelection(cached, range)
      return selectionRangeForAction(layerForSelection(cached, range).tree, request.action, range)
    }),
  }
}

const selectionRangeForAction = (
  tree: Tree,
  action: TreeSitterSelectionRequest['action'],
  range: TreeSitterSelectionRange,
): TreeSitterSelectionRange => {
  if (action === 'selectToken') return tokenRangeAt(tree.rootNode, range)
  return expandedRangeAt(tree.rootNode, range)
}

const tokenRangeAt = (root: Node, range: TreeSitterSelectionRange): TreeSitterSelectionRange => {
  const index = clampSelectionIndex(root, range.startIndex)
  const node = nonEmptyNode(root.descendantForIndex(index, index), root)
  return rangeForSelectionNode(node)
}

const expandedRangeAt = (root: Node, range: TreeSitterSelectionRange): TreeSitterSelectionRange => {
  const node = root.namedDescendantForIndex(range.startIndex, range.endIndex) ?? root
  const containing = containingNamedNode(node, range)
  return rangeForSelectionNode(containing)
}

const containingNamedNode = (node: Node, range: TreeSitterSelectionRange): Node => {
  let current: Node | null = node

  while (current) {
    if (current.isNamed && strictlyContainsRange(current, range)) return current
    current = current.parent
  }

  return node.tree.rootNode
}

const nonEmptyNode = (node: Node | null, fallback: Node): Node => {
  let current = node

  while (current) {
    if (current.endIndex > current.startIndex) return current
    current = current.parent
  }

  return fallback
}

const rangeForSelectionNode = (node: Node): TreeSitterSelectionRange => ({
  startIndex: node.startIndex,
  endIndex: node.endIndex,
})

const strictlyContainsRange = (node: Node, range: TreeSitterSelectionRange): boolean => {
  if (node.startIndex > range.startIndex) return false
  if (node.endIndex < range.endIndex) return false
  return node.startIndex < range.startIndex || node.endIndex > range.endIndex
}

const clampSelectionIndex = (root: Node, index: number): number => {
  if (root.endIndex <= root.startIndex) return root.startIndex
  return Math.max(root.startIndex, Math.min(index, root.endIndex - 1))
}

const layerForSelection = (
  document: ParsedDocument,
  range: TreeSitterSelectionRange,
): ParsedLayer => deepestLayerForSelection(document, range) ?? rootLayerForDocument(document)

export const deepestLayerForSelection = (
  document: ParsedDocument,
  range: TreeSitterSelectionRange,
): ParsedLayer | null => {
  let best: ParsedLayer | null = null
  for (const layer of document.layers) {
    if (!layerContainsSelection(layer, range)) continue
    if (best && layer.depth < best.depth) continue
    best = layer
  }

  return best
}

const layerContainsSelection = (layer: ParsedLayer, range: TreeSitterSelectionRange): boolean => {
  if (layer.kind === 'root') return true
  return layer.ranges.some((layerRange) => rangeInsideLayerRange(range, layerRange))
}

const rangeInsideLayerRange = (
  range: TreeSitterSelectionRange,
  layerRange: TreeSitterRange,
): boolean => {
  const start = Math.min(range.startIndex, range.endIndex)
  const end = Math.max(range.startIndex, range.endIndex)
  if (start < layerRange.startIndex) return false
  if (end > layerRange.endIndex) return false
  return true
}

const staleSelectionResult = (request: TreeSitterSelectionRequest): TreeSitterSelectionResult => ({
  documentId: request.documentId,
  snapshotVersion: request.snapshotVersion,
  languageId: request.languageId,
  status: 'stale',
  ranges: request.ranges,
})
