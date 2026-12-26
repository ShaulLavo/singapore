import type {
  BracketInfo,
  TreeSitterError,
  TreeSitterParseResult,
  TreeSitterSyntaxRange,
} from './types'
import type { Tree, TreeCursor, Node } from 'web-tree-sitter'

export type TreeWalkVisitors = {
  readonly onBracket: (info: BracketInfo) => void
  readonly onError: (info: TreeSitterError) => void
}

const BRACKET_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
}

const OPEN_BRACKETS = new Set(Object.keys(BRACKET_PAIRS))

const CLOSE_BRACKETS = new Set(Object.values(BRACKET_PAIRS))

export const emptyTreeData = (): Pick<TreeSitterParseResult, 'brackets' | 'errors'> => ({
  brackets: [],
  errors: [],
})

export const collectTreeData = (
  tree: Tree | null,
  range?: TreeSitterSyntaxRange,
): Pick<TreeSitterParseResult, 'brackets' | 'errors'> => {
  const brackets: BracketInfo[] = []
  const errors: TreeSitterError[] = []
  const bracketStack: { char: string; index: number }[] = []
  if (!tree) return emptyTreeData()
  const cursor = tree.walk()
  if (!cursor) return emptyTreeData()

  try {
    // The subtree error flag includes missing descendants.
    const hasErrors = tree.rootNode.hasError
    if (range) {
      walkTreeCursorRange(
        cursor,
        range,
        {
          onBracket: (info) => brackets.push(info),
          onError: (info) => errors.push(info),
        },
        hasErrors,
      )
      return { brackets, errors }
    }

    walkTreeCursor(
      cursor,
      {
        onBracket: (info) => brackets.push(info),
        onError: (info) => errors.push(info),
      },
      bracketStack,
      hasErrors,
    )
  } finally {
    cursor.delete()
  }

  return { brackets, errors }
}

/** How many nodes a paced walk visits between two looks at the clock. */
const WALK_PAUSE_CHECK_NODES = 1_024

/**
 * Walks the nodes that intersect `range`. With `shouldPause` it returns false when asked to stop
 * early, leaving the cursor on the next node and `bracketStack` as it stands: calling it again
 * with both continues the same walk.
 */
export const walkTreeCursorRange = (
  cursor: TreeCursor,
  range: TreeSitterSyntaxRange,
  visitors: TreeWalkVisitors,
  hasErrors: boolean,
  bracketStack: { char: string; index: number }[] = [],
  shouldPause?: () => boolean,
): boolean => {
  let visited = 0
  while (true) {
    visited += 1
    if (shouldPause && visited % WALK_PAUSE_CHECK_NODES === 0 && shouldPause()) return false
    if (cursor.endIndex <= range.startIndex) {
      if (!advanceCursorPastSubtree(cursor)) return true
      continue
    }
    // Following subtrees start at or after this position in tree-sitter's source order.
    const start = cursor.startIndex
    if (start >= range.endIndex) return true

    collectCursorDiagnostics(cursor, visitors, bracketStack, hasErrors)
    // Seek through the ancestors of the left edge. Walking their preceding
    // children one by one makes a small query near EOF scan the entire prefix.
    const descended =
      start < range.startIndex
        ? cursor.gotoFirstChildForIndex(range.startIndex)
        : cursor.gotoFirstChild()
    if (descended) continue
    if (advanceCursorPastSubtree(cursor)) continue
    return true
  }
}

const advanceCursorPastSubtree = (cursor: TreeCursor): boolean => {
  if (cursor.gotoNextSibling()) return true
  return advanceCursorToAncestorSibling(cursor)
}

const advanceCursorToAncestorSibling = (cursor: TreeCursor): boolean => {
  while (cursor.gotoParent()) {
    if (cursor.gotoNextSibling()) return true
  }

  return false
}

const walkTreeCursor = (
  cursor: TreeCursor,
  visitors: TreeWalkVisitors,
  bracketStack: { char: string; index: number }[],
  hasErrors: boolean,
): void => {
  while (true) {
    collectCursorDiagnostics(cursor, visitors, bracketStack, hasErrors)

    if (cursor.gotoFirstChild()) continue
    if (cursor.gotoNextSibling()) continue

    while (true) {
      if (!cursor.gotoParent()) return
      if (cursor.gotoNextSibling()) break
    }
  }
}

const collectCursorDiagnostics = (
  cursor: TreeCursor,
  visitors: TreeWalkVisitors,
  bracketStack: { char: string; index: number }[],
  hasErrors: boolean,
): void => {
  const type = cursor.nodeType
  const isMissing = hasErrors && cursor.nodeIsMissing
  const isBracket = OPEN_BRACKETS.has(type) || CLOSE_BRACKETS.has(type)
  const isError = type === 'ERROR' || isMissing
  if (!isBracket && !isError) return

  const startIndex = cursor.startIndex
  if (isBracket) {
    const bracket = collectBracketInfo(type, startIndex, bracketStack)
    if (bracket) visitors.onBracket(bracket)
  }
  if (!isError) return

  visitors.onError({
    startIndex,
    endIndex: cursor.endIndex,
    isMissing,
    message: type,
  })
}

export const collectBracket = (
  node: Node,
  bracketStack: { char: string; index: number }[],
): BracketInfo | null => collectBracketInfo(node.type, node.startIndex, bracketStack)

const collectBracketInfo = (
  type: string,
  startIndex: number,
  bracketStack: { char: string; index: number }[],
): BracketInfo | null => {
  if (OPEN_BRACKETS.has(type)) {
    bracketStack.push({ char: type, index: startIndex })
    return { index: startIndex, char: type, depth: bracketStack.length }
  }

  if (!CLOSE_BRACKETS.has(type)) return null

  const depth = bracketStack.length > 0 ? bracketStack.length : 1
  const last = bracketStack[bracketStack.length - 1]
  if (last && BRACKET_PAIRS[last.char] === type) bracketStack.pop()
  return { index: startIndex, char: type, depth }
}

export const collectError = (node: Node): TreeSitterError | null => {
  if (!node.isError && !node.isMissing) return null

  return {
    startIndex: node.startIndex,
    endIndex: node.endIndex,
    isMissing: node.isMissing,
    message: node.type,
  }
}
