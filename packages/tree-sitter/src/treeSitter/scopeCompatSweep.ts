import type { ScopeResult } from '@shaulavo/tree-sitter-scope-compat'
import type { ParsedDocument, ParsedLayer } from './parsedDocument'
import type { TreeSitterSyntaxRange } from './types'

export const FALLBACK_SCOPE_INFO: Readonly<
  Record<string, { readonly rootScope: string; readonly scopeSuffix: string }>
> = {
  astro: { rootScope: 'source.astro', scopeSuffix: '.astro' },
  bibtex: { rootScope: 'text.bibtex', scopeSuffix: '.bibtex' },
  c: { rootScope: 'source.c', scopeSuffix: '.c' },
  clojure: { rootScope: 'source.clojure', scopeSuffix: '.clojure' },
  cpp: { rootScope: 'source.cpp', scopeSuffix: '.cpp' },
  csharp: { rootScope: 'source.cs', scopeSuffix: '.cs' },
  dart: { rootScope: 'source.dart', scopeSuffix: '.dart' },
  diff: { rootScope: 'source.diff', scopeSuffix: '.diff' },
  dockerfile: { rootScope: 'source.dockerfile', scopeSuffix: '.dockerfile' },
  elixir: { rootScope: 'source.elixir', scopeSuffix: '.elixir' },
  fsharp: { rootScope: 'source.fsharp', scopeSuffix: '.fsharp' },
  'fsharp-signature': { rootScope: 'source.fsharp', scopeSuffix: '.fsharp' },
  gleam: { rootScope: 'source.gleam', scopeSuffix: '.gleam' },
  graphql: { rootScope: 'source.graphql', scopeSuffix: '.graphql' },
  haskell: { rootScope: 'source.haskell', scopeSuffix: '.haskell' },
  ini: { rootScope: 'source.ini', scopeSuffix: '.ini' },
  java: { rootScope: 'source.java', scopeSuffix: '.java' },
  jsdoc: { rootScope: 'comment.block.documentation.js', scopeSuffix: '.jsdoc' },
  jsonc: { rootScope: 'source.json.comments', scopeSuffix: '.json' },
  julia: { rootScope: 'source.julia', scopeSuffix: '.julia' },
  kotlin: { rootScope: 'source.kotlin', scopeSuffix: '.kotlin' },
  latex: { rootScope: 'text.tex.latex', scopeSuffix: '.tex' },
  lua: { rootScope: 'source.lua', scopeSuffix: '.lua' },
  makefile: { rootScope: 'source.makefile', scopeSuffix: '.makefile' },
  markdown: { rootScope: 'text.html.markdown', scopeSuffix: '.markdown' },
  mdx: { rootScope: 'source.mdx', scopeSuffix: '.mdx' },
  nix: { rootScope: 'source.nix', scopeSuffix: '.nix' },
  'objective-c': { rootScope: 'source.objc', scopeSuffix: '.objc' },
  'objective-cpp': { rootScope: 'source.objcpp', scopeSuffix: '.objcpp' },
  ocaml: { rootScope: 'source.ocaml', scopeSuffix: '.ocaml' },
  'ocaml-interface': { rootScope: 'source.ocaml', scopeSuffix: '.ocaml' },
  php: { rootScope: 'source.php', scopeSuffix: '.php' },
  powershell: { rootScope: 'source.powershell', scopeSuffix: '.powershell' },
  prisma: { rootScope: 'source.prisma', scopeSuffix: '.prisma' },
  r: { rootScope: 'source.r', scopeSuffix: '.r' },
  regex: { rootScope: 'source.regexp', scopeSuffix: '.regexp' },
  ruby: { rootScope: 'source.ruby', scopeSuffix: '.ruby' },
  scala: { rootScope: 'source.scala', scopeSuffix: '.scala' },
  scss: { rootScope: 'source.css.scss', scopeSuffix: '.scss' },
  sql: { rootScope: 'source.sql', scopeSuffix: '.sql' },
  svelte: { rootScope: 'source.svelte', scopeSuffix: '.svelte' },
  swift: { rootScope: 'source.swift', scopeSuffix: '.swift' },
  terraform: { rootScope: 'source.hcl.terraform', scopeSuffix: '.terraform' },
  typst: { rootScope: 'source.typst', scopeSuffix: '.typst' },
  vue: { rootScope: 'text.html.vue', scopeSuffix: '.vue' },
  xml: { rootScope: 'text.xml', scopeSuffix: '.xml' },
  zig: { rootScope: 'source.zig', scopeSuffix: '.zig' },
}

export type MultiLayerSpan = {
  readonly from: number
  readonly to: number
  readonly depth: number
  readonly streamIndex: number
  readonly subIndex: number
  readonly origFrom: number
  readonly origTo: number
  readonly pattern: number
  readonly ordinal: number
  readonly scopeIds: readonly number[]
}

type LayerRangeEntry = {
  readonly layerIndex: number
  readonly layer: ParsedLayer
  readonly rangeIndex: number
  readonly startIndex: number
  readonly endIndex: number
}

type LayerRangeIntervalNode = {
  readonly entry: LayerRangeEntry
  readonly maxEnd: number
  readonly left: LayerRangeIntervalNode | null
  readonly right: LayerRangeIntervalNode | null
}

export type LayerRangeIndex = {
  readonly root: { readonly layerIndex: number; readonly layer: ParsedLayer } | null
  readonly nonRootTree: LayerRangeIntervalNode | null
}

export type IndexedLayerMatch = {
  readonly layerIndex: number
  readonly layer: ParsedLayer
  readonly activeRanges: readonly TreeSitterSyntaxRange[]
}

export type LayerRangeQueryStats = {
  visited: number
}

export const buildLayerRangeIndex = (layers: readonly ParsedLayer[]): LayerRangeIndex => {
  let root: LayerRangeIndex['root'] = null
  const entries: LayerRangeEntry[] = []
  for (let layerIndex = 0; layerIndex < layers.length; layerIndex += 1) {
    const layer = layers[layerIndex]!
    if (layer.kind === 'root') {
      root = { layerIndex, layer }
      continue
    }
    appendNonRootEntries(entries, layer, layerIndex)
  }
  entries.sort(compareLayerRangeEntries)
  return { root, nonRootTree: buildIntervalNode(entries, 0, entries.length - 1) }
}

export const ensureLayerRangeIndex = (document: ParsedDocument): LayerRangeIndex => {
  if (document.layerRangeIndex) return document.layerRangeIndex
  const index = buildLayerRangeIndex(document.layers)
  document.layerRangeIndex = index
  return index
}

export const queryLayerRangeIndex = (
  index: LayerRangeIndex,
  slice: TreeSitterSyntaxRange,
  stats?: LayerRangeQueryStats,
): IndexedLayerMatch[] => {
  if (slice.endIndex <= slice.startIndex) return []
  const matches: LayerRangeEntry[] = []
  collectIntersectingNodes(index.nonRootTree, slice, matches, stats)
  if (matches.length === 0) {
    return index.root
      ? [{ layerIndex: index.root.layerIndex, layer: index.root.layer, activeRanges: [slice] }]
      : []
  }
  matches.sort(compareLayerRangeOrder)
  return groupLayerMatches(index.root, matches, slice)
}

export const layerFullBounds = (layer: ParsedLayer): TreeSitterSyntaxRange => {
  if (layer.bounds) return layer.bounds
  let startIndex = Infinity
  let endIndex = -Infinity
  for (const range of layer.ranges) {
    if (range.startIndex < startIndex) startIndex = range.startIndex
    if (range.endIndex > endIndex) endIndex = range.endIndex
  }
  const bounds = startIndex <= endIndex ? { startIndex, endIndex } : { startIndex: 0, endIndex: 0 }
  layer.bounds = bounds
  return bounds
}

const appendNonRootEntries = (
  entries: LayerRangeEntry[],
  layer: ParsedLayer,
  layerIndex: number,
): void => {
  let minStart = Infinity
  let maxEnd = -Infinity
  for (let rangeIndex = 0; rangeIndex < layer.ranges.length; rangeIndex += 1) {
    const range = layer.ranges[rangeIndex]!
    if (range.startIndex < minStart) minStart = range.startIndex
    if (range.endIndex > maxEnd) maxEnd = range.endIndex
    if (range.endIndex <= range.startIndex) continue
    entries.push({
      layerIndex,
      layer,
      rangeIndex,
      startIndex: range.startIndex,
      endIndex: range.endIndex,
    })
  }
  layer.bounds =
    minStart <= maxEnd ? { startIndex: minStart, endIndex: maxEnd } : { startIndex: 0, endIndex: 0 }
}

const compareLayerRangeEntries = (left: LayerRangeEntry, right: LayerRangeEntry): number =>
  left.startIndex - right.startIndex ||
  left.layerIndex - right.layerIndex ||
  left.rangeIndex - right.rangeIndex

const compareLayerRangeOrder = (left: LayerRangeEntry, right: LayerRangeEntry): number =>
  left.layerIndex - right.layerIndex || left.rangeIndex - right.rangeIndex

const buildIntervalNode = (
  entries: readonly LayerRangeEntry[],
  lo: number,
  hi: number,
): LayerRangeIntervalNode | null => {
  if (lo > hi) return null
  const mid = (lo + hi) >>> 1
  const entry = entries[mid]!
  const left = buildIntervalNode(entries, lo, mid - 1)
  const right = buildIntervalNode(entries, mid + 1, hi)
  const maxEnd = Math.max(entry.endIndex, left?.maxEnd ?? -1, right?.maxEnd ?? -1)
  return { entry, maxEnd, left, right }
}

const collectIntersectingNodes = (
  node: LayerRangeIntervalNode | null,
  slice: TreeSitterSyntaxRange,
  matches: LayerRangeEntry[],
  stats?: LayerRangeQueryStats,
): void => {
  if (!node || node.maxEnd <= slice.startIndex) return
  if (stats) stats.visited += 1
  if (node.left && node.left.maxEnd > slice.startIndex) {
    collectIntersectingNodes(node.left, slice, matches, stats)
  }
  if (node.entry.startIndex >= slice.endIndex) return
  if (node.entry.endIndex > slice.startIndex) matches.push(node.entry)
  if (node.right && node.right.maxEnd > slice.startIndex) {
    collectIntersectingNodes(node.right, slice, matches, stats)
  }
}

const groupLayerMatches = (
  root: LayerRangeIndex['root'],
  matches: readonly LayerRangeEntry[],
  slice: TreeSitterSyntaxRange,
): IndexedLayerMatch[] => {
  const result: IndexedLayerMatch[] = []
  let rootInserted = root === null
  let currentLayerIndex = -1
  let currentRanges: TreeSitterSyntaxRange[] = []

  for (const entry of matches) {
    if (!rootInserted && root && root.layerIndex < entry.layerIndex) {
      result.push({ layerIndex: root.layerIndex, layer: root.layer, activeRanges: [slice] })
      rootInserted = true
    }
    const clipped = {
      startIndex: Math.max(slice.startIndex, entry.startIndex),
      endIndex: Math.min(slice.endIndex, entry.endIndex),
    }
    if (entry.layerIndex !== currentLayerIndex) {
      currentLayerIndex = entry.layerIndex
      currentRanges = [clipped]
      result.push({ layerIndex: entry.layerIndex, layer: entry.layer, activeRanges: currentRanges })
      continue
    }
    currentRanges.push(clipped)
  }
  if (!rootInserted && root) {
    result.push({ layerIndex: root.layerIndex, layer: root.layer, activeRanges: [slice] })
  }
  return result
}

export const buildComposedScopeResult = (
  sourceLength: number,
  slice: TreeSitterSyntaxRange,
  readSlice: (start: number, end: number) => string,
  spans: MultiLayerSpan[],
  boundaries: Set<number>,
  scopes: readonly string[],
): ScopeResult => {
  spans.sort(compareEntrySpan)
  const sepEnd = Math.min(sourceLength, slice.endIndex + 1)
  const sepText = readSlice(slice.startIndex, sepEnd)
  const separators = collectWindowLineSeparators(
    sepText,
    slice.startIndex,
    slice.endIndex,
    boundaries,
  )
  const points = Array.from(boundaries)
  points.sort((left, right) => left - right)
  return sweepMultiLayerSpans(
    sourceLength,
    { start: slice.startIndex, end: slice.endIndex },
    points,
    spans,
    separators,
    scopes,
  )
}

const compareEntrySpan = (left: MultiLayerSpan, right: MultiLayerSpan): number =>
  left.from - right.from || compareActiveSpan(left, right)

const compareActiveSpan = (left: MultiLayerSpan, right: MultiLayerSpan): number =>
  left.depth - right.depth ||
  left.streamIndex - right.streamIndex ||
  left.subIndex - right.subIndex ||
  left.origFrom - right.origFrom ||
  right.origTo - left.origTo ||
  left.pattern - right.pattern ||
  left.ordinal - right.ordinal

export const internScope = (
  scope: string,
  scopes: string[],
  scopeIds: Map<string, number>,
): number => {
  const existing = scopeIds.get(scope)
  if (existing !== undefined) return existing
  const id = scopes.length
  scopes.push(scope)
  scopeIds.set(scope, id)
  return id
}

const collectWindowLineSeparators = (
  text: string,
  windowStart: number,
  windowEnd: number,
  boundaries: Set<number>,
): Map<number, number> => {
  const separators = new Map<number, number>()
  const limit = windowEnd - windowStart
  let cursor = 0
  while (cursor < limit) {
    const code = text.charCodeAt(cursor)
    if (code === 10) {
      const offset = windowStart + cursor
      separators.set(offset, offset + 1)
      boundaries.add(offset)
      boundaries.add(offset + 1)
      cursor += 1
      continue
    }
    if (code === 13 && cursor + 1 < text.length && text.charCodeAt(cursor + 1) === 10) {
      const offset = windowStart + cursor
      const end = Math.min(windowEnd, offset + 2)
      separators.set(offset, end)
      boundaries.add(offset)
      boundaries.add(end)
      cursor += 2
      continue
    }
    cursor += 1
  }
  return separators
}

const sweepMultiLayerSpans = (
  sourceLength: number,
  window: { readonly start: number; readonly end: number },
  points: readonly number[],
  spans: readonly MultiLayerSpan[],
  separators: ReadonlyMap<number, number>,
  scopes: readonly string[],
): ScopeResult => {
  const paths: (readonly number[])[] = [Object.freeze([]), Object.freeze([0])]
  const pathIndex = new Map<string, number>([
    ['', 0],
    ['0', 1],
  ])
  const active: MultiLayerSpan[] = []
  const rawSegments: number[] = []
  let spanIndex = 0
  let separatorEnd = -1

  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index]!
    const to = points[index + 1]!
    if (from >= to) continue
    pruneExpiredSpans(active, from)
    const added = advanceActiveSpans(active, spans, spanIndex, from)
    spanIndex = added.nextIndex
    if (added.changed && active.length > 1) active.sort(compareActiveSpan)
    const sep = separators.get(from)
    if (sep !== undefined) separatorEnd = sep
    const pathId = from < separatorEnd ? 0 : buildActivePath(active, paths, pathIndex)
    const len = rawSegments.length
    if (len > 0 && rawSegments[len - 2] === from && rawSegments[len - 1] === pathId) {
      rawSegments[len - 2] = to
      continue
    }
    rawSegments.push(from, to, pathId)
  }

  return Object.freeze({
    sourceLength,
    window: Object.freeze(window),
    segments: Uint32Array.from(rawSegments),
    paths: Object.freeze(paths),
    scopes: Object.freeze(scopes),
  })
}

const pruneExpiredSpans = (active: MultiLayerSpan[], from: number): void => {
  let write = 0
  for (let read = 0; read < active.length; read += 1) {
    const span = active[read]!
    if (span.to > from) active[write++] = span
  }
  active.length = write
}

const advanceActiveSpans = (
  active: MultiLayerSpan[],
  spans: readonly MultiLayerSpan[],
  index: number,
  from: number,
): { readonly nextIndex: number; readonly changed: boolean } => {
  let cursor = index
  let changed = false
  while (cursor < spans.length && spans[cursor]!.from <= from) {
    const span = spans[cursor]!
    if (span.to > from) {
      active.push(span)
      changed = true
    }
    cursor += 1
  }
  return { nextIndex: cursor, changed }
}

const buildActivePath = (
  active: readonly MultiLayerSpan[],
  paths: (readonly number[])[],
  pathIndex: Map<string, number>,
): number => {
  if (active.length === 0) return 1
  const stack = [0]
  for (const span of active) {
    for (const id of span.scopeIds) {
      if (stack[stack.length - 1] !== id) stack.push(id)
    }
  }
  const key = stack.join(',')
  const existing = pathIndex.get(key)
  if (existing !== undefined) return existing
  const id = paths.length
  paths.push(Object.freeze(stack))
  pathIndex.set(key, id)
  return id
}
