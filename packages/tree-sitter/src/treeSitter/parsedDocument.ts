import type {
  TreeSitterLanguageId,
  TreeSitterDegradedState,
  TreeSitterSyntaxRange,
  TreeSitterParseResult,
} from './types'
import type { Tree, Range as TreeSitterRange, Query } from 'web-tree-sitter'
import type { MarkdownDocument } from 'tree-sitter-md'
import type { TreeSitterPieceTableInput } from './source'
import type { TreeSitterLanguageScope } from './registry'
import type { LayerRangeIndex } from './scopeCompatSweep'

export type LayerKind = 'root' | 'injection' | 'combined-injection'

export type LayerKey = string

export type SharedInjectedMarkdown = {
  readonly document: MarkdownDocument
  refCount: number
}

export type ParsedLayer = {
  readonly id: string
  readonly key: LayerKey
  readonly kind: LayerKind
  readonly parentId: string | null
  readonly parentLanguageId: TreeSitterLanguageId | null
  readonly languageId: TreeSitterLanguageId
  readonly depth: number
  readonly tree: Tree
  readonly ranges: readonly TreeSitterRange[]
  bounds?: TreeSitterSyntaxRange
  injectedMarkdown?: SharedInjectedMarkdown
}

export type ParsedDocument = {
  readonly readOnly: boolean
  readonly markdown?: MarkdownDocument
  mergeUnitTree?: Tree
  mergeUnitParents?: WeakMap<Query, Map<number, boolean>>
  projections?: Set<ProjectedDocument>
  readonly snapshotVersion: number
  readonly languageId: TreeSitterLanguageId
  /** The provider's grammar scope. The worker may cache grammars from other sessions. */
  readonly languageScope?: TreeSitterLanguageScope
  readonly languageRegistryVersion?: number
  readonly source: TreeSitterPieceTableInput
  readonly layers: readonly ParsedLayer[]
  layerRangeIndex?: LayerRangeIndex
  readonly degraded: readonly TreeSitterDegradedState[]
  readonly missingLanguages: readonly string[]
  readonly size: number
  lastUsed: number
}

export type ProjectedDocument = {
  readonly entries: Map<number, ProjectedDocument>
  readonly runtimeSessionId: string
  readonly base: ParsedDocument
  readonly document: ParsedDocument
  readonly parentRange?: TreeSitterSyntaxRange
}

export type FlattenedDocument = Pick<
  TreeSitterParseResult,
  | 'captures'
  | 'folds'
  | 'brackets'
  | 'errors'
  | 'injections'
  | 'tokens'
  | 'tokensPacked'
  | 'records'
  | 'theme'
  | 'untokenizedLines'
  | 'grammarId'
  | 'colorReceipt'
> & {
  readonly degraded: readonly TreeSitterDegradedState[]
}

let nextUse = 1

export const nextSnapshotUse = (): number => nextUse++

export type Writable<T> = {
  -readonly [K in keyof T]: T[K] extends readonly (infer U)[] ? U[] : T[K]
}

export const rootLayerForDocument = (document: ParsedDocument): ParsedLayer => {
  const root = document.layers.find((layer) => layer.kind === 'root')
  if (!root) throw new Error('Tree-sitter parsed document is missing a root layer')
  return root
}

export const appendItems = <T>(target: T[], items: readonly T[]): void => {
  for (const item of items) target.push(item)
}
