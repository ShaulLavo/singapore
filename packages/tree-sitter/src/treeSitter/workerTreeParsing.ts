import { retainRuntime, type Runtime } from './workerLanguageRuntime'
import { type TreeSitterPieceTableInput, readTreeSitterPieceTableInput } from './source'
import {
  type CancellationContext,
  assertNotCancelled,
  incrementCount,
  yieldWorker,
  nowMs,
  measurePhase,
  isCancelled,
  SyntaxRequestCancelled,
} from './workerCancellation'
import type { ParsedLayer } from './parsedDocument'
import { type Language, type Tree, type Range as TreeSitterRange, Parser } from 'web-tree-sitter'
import { rangeForNode } from './workerSyntaxRanges'

export const parseCompleteRoot = async (
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
): Promise<ParsedLayer> =>
  rootLayerForTree(runtime, await parseTreeSlices(runtime, source, context, { phase: 'parseRoot' }))

export const parseTreeSlices = async (
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  context: CancellationContext,
  options: {
    readonly phase: 'parseRoot' | 'parseInjection'
    readonly oldTree?: Tree | null
    readonly ranges?: readonly TreeSitterRange[]
  },
): Promise<Tree> => {
  const ranges = options.ranges ? Array.from(options.ranges) : undefined
  const input = (index: number, _position?: unknown, endIndex?: number) =>
    ranges
      ? readInjectedInput(source, ranges, index, endIndex)
      : readTreeSitterPieceTableInput(source, index, endIndex)
  const releaseRuntime = retainRuntime(runtime)
  try {
    return await parseTreeInput(runtime.language, input, context, { ...options, ranges })
  } finally {
    releaseRuntime()
  }
}

export const parseTreeInput = async (
  language: Language,
  input: (index: number) => string | undefined,
  context: CancellationContext,
  options: TreeSliceOptions,
): Promise<Tree> => {
  const parser = new Parser()
  try {
    parser.setLanguage(language)
    return await resumeTreeSlices(parser, input, context, options)
  } finally {
    parser.delete()
  }
}

type TreeSliceOptions = {
  readonly phase: 'parseRoot' | 'parseInjection'
  readonly oldTree?: Tree | null
  readonly ranges?: TreeSitterRange[]
}

export const resumeTreeSlices = async (
  parser: Parser,
  input: (index: number) => string | undefined,
  context: CancellationContext,
  options: TreeSliceOptions,
): Promise<Tree> => {
  for (;;) {
    assertNotCancelled(context)
    const tree = parseTreeSlice(parser, input, context, options)
    incrementCount(context, options.phase === 'parseRoot' ? 'parseSlices' : 'injectionSlices', 1)
    if (tree) return tree
    assertNotCancelled(context)
    await yieldWorker()
  }
}

export const parseTreeSlice = (
  parser: Parser,
  input: (index: number) => string | undefined,
  context: CancellationContext,
  options: TreeSliceOptions,
): Tree | null => {
  const started = nowMs()
  return measurePhase(context, options.phase, () =>
    parser.parse(input, options.oldTree ?? null, {
      includedRanges: options.ranges,
      progressCallback: () => isCancelled(context) || nowMs() - started >= 8,
    }),
  )
}

export const parseSource = (
  parser: Parser,
  source: TreeSitterPieceTableInput,
  oldTree: Tree | null,
  context: CancellationContext,
): Tree => {
  const tree = parser.parse(
    (index, _position, endIndex?: number) => readTreeSitterPieceTableInput(source, index, endIndex),
    oldTree,
    {
      progressCallback: () => isCancelled(context),
    },
  )
  if (tree) return tree
  parser.reset()
  if (isCancelled(context)) throw new SyntaxRequestCancelled()
  throw new Error('Tree-sitter parse returned no tree')
}

export const parseRootLayer = (
  runtime: Runtime,
  source: TreeSitterPieceTableInput,
  oldTree: Tree | null,
  context: CancellationContext,
): ParsedLayer => {
  return rootLayerForTree(runtime, parseSource(runtime.parser, source, oldTree, context))
}

export const rootLayerForTree = (runtime: Runtime, tree: Tree): ParsedLayer => {
  return {
    id: 'root',
    key: 'root',
    kind: 'root',
    parentId: null,
    parentLanguageId: null,
    languageId: runtime.descriptor.id,
    depth: 0,
    tree,
    ranges: [rangeForNode(tree.rootNode)],
  }
}

export const parseInjectedSource = (
  parser: Parser,
  source: TreeSitterPieceTableInput,
  ranges: readonly TreeSitterRange[],
  oldTree: Tree | null,
  context: CancellationContext,
): Tree => {
  const tree = parser.parse(
    (index, _position, endIndex?: number) => readInjectedInput(source, ranges, index, endIndex),
    oldTree,
    {
      includedRanges: [...ranges],
      progressCallback: () => isCancelled(context),
    },
  )
  if (tree) return tree
  parser.reset()
  if (isCancelled(context)) throw new SyntaxRequestCancelled()
  throw new Error('Tree-sitter injection parse returned no tree')
}

// A read stops at the end of the range it starts in: past it the parser jumps to the next range,
// and a batch read there would copy text the layer never sees into wasm memory.
export const readInjectedInput = (
  source: TreeSitterPieceTableInput,
  ranges: readonly TreeSitterRange[],
  index: number,
  endIndex?: number,
): string | undefined => {
  const end = readEndForRanges(ranges, index)
  if (end === null) return undefined

  const text = readTreeSitterPieceTableInput(source, index, endIndex)
  if (text === undefined || index + text.length <= end) return text
  return text.slice(0, end - index)
}

const readEndForRanges = (ranges: readonly TreeSitterRange[], index: number): number | null => {
  for (const range of ranges) {
    if (index < range.endIndex) return range.endIndex
  }
  return null
}
