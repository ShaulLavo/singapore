import {
  anchorAfter,
  anchorBefore,
  lineRange,
  offsetToPoint,
  type PieceTableAnchor,
  type PieceTableEdit,
  type PieceTableSnapshot,
  type Point,
  resolveAnchor,
} from '@singapore-editor/textbuffer'
import {
  createInlineRow,
  type InlineCursorStops,
  type InlineReplacementRender,
  type InlineReplacement,
  type InlineWrapStyleRun,
  type InlineRow,
  type MaterializedInlineRow,
  type InvalidatedRange,
  inlineColumnToSourceColumn,
  sourceColumnToInlineColumn,
} from './displayTransforms'
import type { TransformBias, TextReadSnapshot, TextOffsetRange } from '@singapore-editor/core'

declare const inlinePointBrand: unique symbol

export type InlinePoint = Point & {
  readonly [inlinePointBrand]: true
}

/**
 * When a caret or selection shows the source under a replacement: on touching it (edges included),
 * only from strictly inside it, or never.
 */
export type InlineReplacementReveal = 'touch' | 'inside' | 'never'

export type InlineReplacementSpec = {
  readonly id: string
  readonly startIndex: number
  readonly endIndex: number
  readonly text: string
  /** Phantom text hung off the point `startIndex === endIndex`, standing in for nothing. */
  readonly insertion?: boolean
  /** Styles live source text with one-to-one caret and selection mapping. */
  readonly passthrough?: boolean
  readonly priority?: number
  readonly kind?: string
  readonly className?: string
  readonly cursorStops?: InlineCursorStops
  /** Wraps textual paint into independently rendered display-row fragments. */
  readonly wrap?: 'text'
  readonly wrapStyleRuns?: readonly InlineWrapStyleRun[]
  /** Paints the supplied display text as a node and returns its mount's cleanup. */
  readonly render?: InlineReplacementRender
  /** Replacements sharing a group reveal together, so both `**` fences of one construct unhide. */
  readonly groupId?: string
  /** Defaults to `'touch'`. */
  readonly reveal?: InlineReplacementReveal
  readonly revealRange?: TextOffsetRange
  /** Deletes take the whole span, and caret motion never rests strictly inside it. */
  readonly atomic?: boolean
  /**
   * The span is all or part of a run of one character whose length gives it its meaning, as a `*`
   * fence is. An edit that changes the length of the run drops the group until its provider runs
   * again.
   */
  readonly delimiter?: boolean
  /**
   * Identity of a rendered node across maps. A replacement whose key a live mount already holds keeps
   * that node, so an id derived from an offset does not remount the widget on every edit before it.
   */
  readonly key?: string
  readonly metadata?: unknown
}

export type InlineReplacementRange = {
  readonly id: string
  readonly start: PieceTableAnchor
  readonly end: PieceTableAnchor
  readonly startOffset: number
  readonly endOffset: number
  readonly startPoint: Point
  readonly endPoint: Point
  readonly text: string
  readonly insertion?: boolean
  readonly passthrough?: boolean
  readonly priority?: number
  readonly sourceOrder?: number
  readonly kind?: string
  readonly className?: string
  readonly cursorStops?: InlineCursorStops
  /** Wraps textual paint into independently rendered display-row fragments. */
  readonly wrap?: 'text'
  readonly wrapStyleRuns?: readonly InlineWrapStyleRun[]
  readonly render?: InlineReplacementRender
  readonly groupId?: string
  readonly reveal?: InlineReplacementReveal
  readonly revealRange?: {
    readonly start: PieceTableAnchor
    readonly end: PieceTableAnchor
    readonly offsets: TextOffsetRange
  }
  readonly atomic?: boolean
  readonly delimiter?: boolean
  readonly key?: string
  readonly metadata?: unknown
}

export type InlineMap = {
  readonly snapshot: PieceTableSnapshot
  readonly candidates: readonly InlineReplacementRange[]
  readonly ranges: readonly InlineReplacementRange[]
  readonly rowReplacements: ReadonlyMap<number, readonly InlineReplacement[]>
}

type InlineMapInvalidationReason = 'external-edit' | 'replacement-changed' | 'replacement-dropped'

type InlineMapInvalidatedRange = InvalidatedRange<InlinePoint> & {
  readonly reason: InlineMapInvalidationReason
}

export type InlineMapUpdate = {
  readonly map: InlineMap
  readonly invalidations: readonly InlineMapInvalidatedRange[]
}

const EMPTY_REPLACEMENTS: readonly InlineReplacement[] = []
const candidateRowIndexes = new WeakMap<InlineMap, ReadonlyInlineRows>()
const revealIndexes = new WeakMap<InlineMap, InlineRevealIndex>()
const revealProjections = new WeakMap<InlineMap, InlineRevealProjection>()
const hiddenMarkerMaps = new WeakMap<InlineMap, boolean>()

export const createInlineMap = (
  snapshot: PieceTableSnapshot,
  specs: readonly InlineReplacementSpec[],
): InlineMap => {
  return inlineMapFromRanges(snapshot, anchorInlineCandidates(snapshot, specs))
}

export function anchorInlineCandidates(
  snapshot: PieceTableSnapshot,
  specs: readonly InlineReplacementSpec[],
  source?: { readonly order: number; readonly priority: number },
  scoped = false,
): readonly InlineReplacementRange[] {
  const ranges: InlineReplacementRange[] = []
  const brokenGroups = new Set<string>()
  for (const spec of specs) {
    const range = inlineRangeFromSpec(snapshot, spec, source, scoped)
    if (range) ranges.push(range)
    else if (spec.groupId !== undefined && spec.insertion !== true) {
      brokenGroups.add(
        source && !scoped ? scopedInlineId(source.order, spec.groupId) : spec.groupId,
      )
    }
  }
  if (brokenGroups.size === 0) return ranges
  return ranges.filter((range) => {
    if (range.insertion || range.groupId === undefined) return true
    return !brokenGroups.has(range.groupId)
  })
}

export const updateInlineMapForEdit = (
  map: InlineMap,
  edit: PieceTableEdit,
  nextSnapshot: PieceTableSnapshot,
): InlineMapUpdate => {
  const nextMap = inlineMapFromRanges(nextSnapshot, map.candidates, map.snapshot)

  return { map: nextMap, invalidations: invalidateInlineMapEdit(map, edit, nextMap) }
}

/**
 * The map's replacements as specs at a later snapshot, found through their anchors: what a provider
 * that only reruns when its input changes keeps contributing while the text moves under it.
 */
export const inlineSpecsAtSnapshot = (
  map: Pick<InlineMap, 'snapshot' | 'candidates'>,
  snapshot: PieceTableSnapshot,
): readonly InlineReplacementSpec[] =>
  resolveInlineCandidates(snapshot, map.candidates, map.snapshot).map(inlineSpecFromRange)

// How far from its old line a rewritten line is looked for, in characters either way.
const REWRITE_SEARCH_CHARS = 16_384

/**
 * {@link inlineSpecsAtSnapshot}, plus the replacements an edit rewrote away: one on a line the edit
 * put back word for word nearby, as moving lines does, follows that line. A replacement whose text
 * or {@link InlineReplacementSpec.delimiter} run the edit changed is dropped, so typed text shows
 * until the next parse. Groups stay whole: all carried, all moved with their lines, or gone.
 * `source` is the text the map was built on and `text` the text at `snapshot`.
 */
export const inlineSpecsAfterRewrite = (
  map: Pick<InlineMap, 'snapshot' | 'candidates'>,
  source: TextReadSnapshot,
  snapshot: PieceTableSnapshot,
  text: TextReadSnapshot,
): readonly InlineReplacementSpec[] => {
  const carried = unchangedSpecs(map, source, inlineSpecsAtSnapshot(map, snapshot), text)
  const kept = new Set<string>()
  for (const spec of carried) kept.add(spec.id)
  if (map.candidates.every((range) => kept.has(range.id))) return carried
  const lost = map.candidates.filter((range) => !kept.has(range.id) && range.insertion !== true)
  if (lost.length === 0) return wholeGroups(map, carried)

  const taken = new Set(carried.map((spec) => text.lineAt(spec.startIndex)))
  const moved = new Map<number, number | null>()
  const relocated: InlineReplacementSpec[] = []
  // A group moves as one block: every member by the same distance.
  const groupShift = new Map<string, number | null>()
  for (const range of lost) {
    const oldLine = source.lineAt(range.startOffset)
    if (!moved.has(oldLine)) moved.set(oldLine, rewrittenLineStart(source, oldLine, text, taken))
    const lineStart = moved.get(oldLine)
    if (lineStart === null || lineStart === undefined) continue
    const delta = lineStart - source.lineStart(oldLine)
    relocated.push(shiftedSpec(range, delta))
    if (range.groupId === undefined) continue
    const shift = groupShift.get(range.groupId)
    groupShift.set(range.groupId, shift === undefined || shift === delta ? delta : null)
  }
  const together = relocated.filter(
    (spec) => spec.groupId === undefined || groupShift.get(spec.groupId) !== null,
  )
  return wholeGroups(map, carried).concat(wholeGroups(map, together))
}

/** The carried specs whose source still reads as it did. */
function unchangedSpecs(
  map: Pick<InlineMap, 'candidates'>,
  source: TextReadSnapshot,
  carried: readonly InlineReplacementSpec[],
  text: TextReadSnapshot,
): readonly InlineReplacementSpec[] {
  const before = new Map<string, InlineReplacementRange>()
  for (const range of map.candidates) before.set(range.id, range)
  const previousRun = new DelimiterRun(source)
  const currentRun = new DelimiterRun(text)
  return carried.filter((spec) => {
    if (spec.passthrough) return true
    const old = before.get(spec.id)
    if (!old) return false
    if (spec.delimiter && old.endOffset - old.startOffset !== spec.endIndex - spec.startIndex)
      return false
    const length = spec.delimiter ? previousRun.measure(old.startOffset, old.endOffset) : null
    if (length !== null) {
      const next = currentRun.measure(spec.startIndex, spec.endIndex)
      return length === next && previousRun.character === currentRun.character
    }
    // A provider can report a span that isn't a run. Compare its literal text as usual.
    return (
      source.readRange(old.startOffset, old.endOffset) ===
      text.readRange(spec.startIndex, spec.endIndex)
    )
  })
}

/** Neighboring nested markers share a run. Only the first needs to find its edges. */
class DelimiterRun {
  private left = 0
  private right = 0
  character: string | undefined

  constructor(private readonly text: TextReadSnapshot) {}

  measure(start: number, end: number): number | null {
    if (start >= this.left && end <= this.right) return this.right - this.left
    for (let reach = 1; ; reach *= 2) {
      const from = Math.max(0, start - reach)
      const to = Math.min(this.text.length, end + reach)
      const around = this.text.readRange(from, to)
      const character = around[start - from]
      let first = start - from
      while (first > 0 && around[first - 1] === character) first -= 1
      let last = start - from
      while (last < around.length && around[last] === character) last += 1
      // An edit can break the run inside the hidden span, even if its width stays the same.
      if (from + last < end) return null
      if ((first === 0 && from > 0) || (last === around.length && to < this.text.length)) continue
      this.left = from + first
      this.right = from + last
      this.character = character
      return last - first
    }
  }
}

/** `specs` without any group that lost a member the map had, which would paint half a pair. */
function wholeGroups(
  map: Pick<InlineMap, 'candidates'>,
  specs: readonly InlineReplacementSpec[],
): readonly InlineReplacementSpec[] {
  const present = new Set(specs.map((spec) => spec.id))
  const broken = new Set<string>()
  for (const range of map.candidates) {
    if (range.groupId !== undefined && !present.has(range.id)) broken.add(range.groupId)
  }
  return specs.filter((spec) => spec.groupId === undefined || !broken.has(spec.groupId))
}

/** Where the old line's exact text now starts as a whole line, nearest first, or null. */
function rewrittenLineStart(
  source: TextReadSnapshot,
  oldLine: number,
  text: TextReadSnapshot,
  taken: Set<number>,
): number | null {
  const { start, end } = source.lineRange(oldLine)
  const line = source.readRange(start, end)
  if (line.length === 0) return null
  const windowStart = Math.max(0, start - REWRITE_SEARCH_CHARS)
  const window = text.readRange(windowStart, Math.min(text.length, end + REWRITE_SEARCH_CHARS))
  let best: number | null = null
  for (let at = window.indexOf(line); at >= 0; at = window.indexOf(line, at + 1)) {
    const lineStart = windowStart + at
    const newLine = text.lineAt(lineStart)
    const range = text.lineRange(newLine)
    if (range.start !== lineStart || range.end !== lineStart + line.length) continue
    if (taken.has(newLine)) continue
    if (best === null || Math.abs(lineStart - start) < Math.abs(best - start)) best = lineStart
  }
  if (best !== null) taken.add(text.lineAt(best))
  return best
}

function shiftedSpec(range: InlineReplacementRange, delta: number): InlineReplacementSpec {
  const spec = inlineSpecFromRange(range)
  return {
    ...spec,
    startIndex: spec.startIndex + delta,
    endIndex: spec.endIndex + delta,
    ...(range.revealRange === undefined
      ? {}
      : {
          revealRange: {
            start: range.revealRange.offsets.start + delta,
            end: range.revealRange.offsets.end + delta,
          },
        }),
  }
}

const inlineSpecFromRange = (range: InlineReplacementRange): InlineReplacementSpec => ({
  id: range.id,
  startIndex: range.startOffset,
  endIndex: range.endOffset,
  text: range.text,
  ...(range.insertion === undefined ? {} : { insertion: range.insertion }),
  ...(range.passthrough ? { passthrough: true } : {}),
  ...(range.priority === undefined ? {} : { priority: range.priority }),
  ...(range.kind === undefined ? {} : { kind: range.kind }),
  ...(range.className === undefined ? {} : { className: range.className }),
  ...(range.cursorStops === undefined ? {} : { cursorStops: range.cursorStops }),
  ...(range.wrap === undefined ? {} : { wrap: range.wrap }),
  ...(range.wrapStyleRuns === undefined ? {} : { wrapStyleRuns: range.wrapStyleRuns }),
  ...(range.render === undefined ? {} : { render: range.render }),
  ...(range.groupId === undefined ? {} : { groupId: range.groupId }),
  ...(range.reveal === undefined ? {} : { reveal: range.reveal }),
  ...(range.revealRange === undefined ? {} : { revealRange: range.revealRange.offsets }),
  ...(range.atomic === undefined ? {} : { atomic: range.atomic }),
  ...(range.delimiter === undefined ? {} : { delimiter: range.delimiter }),
  ...(range.key === undefined ? {} : { key: range.key }),
  ...(range.metadata === undefined ? {} : { metadata: range.metadata }),
})

/**
 * Drops every replacement the given ranges touch, along with the rest of each touched group. Feeding
 * the caret and selections through this is what makes markdown source reappear under the cursor:
 * mapping and painting both read the revealed map, so they can never disagree about what is hidden.
 */
export function revealInlineMap(
  map: InlineMap,
  ranges: readonly TextOffsetRange[],
  previous?: InlineMap | null,
): InlineMap {
  if (ranges.length === 0) return map

  const index = inlineRevealIndex(map)
  const revealed = new Set<InlineRevealTarget>()
  for (const selection of ranges) collectTouchedTargets(map, index, selection, revealed)
  if (revealed.size === 0) return map
  const prior = previous && revealProjections.get(previous)
  if (
    prior?.base === map &&
    revealed.size === prior.revealed.size &&
    Array.from(revealed).every((target) => prior.revealed.has(target))
  )
    return previous!

  const dropped = new Set<InlineReplacementRange>()
  for (const target of revealed) for (const range of target.members) dropped.add(range)
  const affected = affectedRevealRows(index, dropped)
  const survivors = Array.from(affected.rows).flatMap(
    (row) =>
      index.candidates
        .get(row)
        ?.filter((range) => survivesReveal(index, dropped, affected.primary, range)) ?? [],
  )
  survivors.sort(inlineRangeOrder)
  const winners = arbitrateInlineRanges(map.snapshot, survivors)
  return projectInlineReveal(map, affected.rows, dropped, winners, revealed)
}

type InlineRevealTarget = {
  readonly span: TextOffsetRange
  readonly reveal: 'touch' | 'inside'
  readonly members: readonly InlineReplacementRange[]
}

type ReadonlyInlineRows = ReadonlyMap<number, readonly InlineReplacementRange[]>

type InlineRevealIndex = {
  readonly candidates: ReadonlyInlineRows
  readonly groups: ReadonlyMap<string, readonly InlineReplacementRange[]>
  readonly targetsByRow: ReadonlyMap<number, readonly InlineRevealTarget[]>
  readonly multiline: readonly InlineRevealTarget[]
  readonly multilineMaxEnds: readonly number[]
  readonly accepted: ReadonlySet<InlineReplacementRange> | null
}

type InlineRevealProjection = {
  readonly base: InlineMap
  readonly affected: ReadonlySet<number>
  readonly replacements: ReadonlyMap<number, readonly InlineReplacement[]>
  readonly revealed: ReadonlySet<InlineRevealTarget>
}

function inlineCandidateRowIndex(map: InlineMap): ReadonlyInlineRows {
  const cached = candidateRowIndexes.get(map)
  if (cached) return cached
  const rows = rangesByRow(map.candidates)
  candidateRowIndexes.set(map, rows)
  return rows
}

function inlineRevealIndex(map: InlineMap): InlineRevealIndex {
  const cached = revealIndexes.get(map)
  if (cached) return cached

  const candidates = inlineCandidateRowIndex(map)
  const groups = new Map<string, InlineReplacementRange[]>()
  for (const range of map.candidates) addRevealMember(groups, range)
  const targetsByRow = new Map<number, InlineRevealTarget[]>()
  const multiline: InlineRevealTarget[] = []
  const targetsByGroup = new Map<string, Set<string>>()
  for (const range of map.candidates) {
    const reveal = range.reveal ?? 'touch'
    if (range.insertion || reveal === 'never') continue
    const members = range.groupId === undefined ? [range] : (groups.get(range.groupId) ?? [range])
    const first = members[0]!
    const last = members.at(-1)!
    const span = range.revealRange?.offsets ?? { start: first.startOffset, end: last.endOffset }
    if (range.groupId !== undefined && !newGroupTarget(targetsByGroup, range.groupId, span, reveal))
      continue
    const startRow = range.revealRange
      ? offsetToPoint(map.snapshot, span.start).row
      : first.startPoint.row
    const endRow = range.revealRange ? offsetToPoint(map.snapshot, span.end).row : last.endPoint.row
    addRevealTarget(targetsByRow, multiline, { span, reveal, members }, startRow, endRow)
  }
  multiline.sort((left, right) => left.span.start - right.span.start)
  let maxEnd = -1
  const multilineMaxEnds = multiline.map((target) => (maxEnd = Math.max(maxEnd, target.span.end)))
  const accepted = map.ranges === map.candidates ? null : new Set(map.ranges)
  const index = { candidates, groups, targetsByRow, multiline, multilineMaxEnds, accepted }
  revealIndexes.set(map, index)
  return index
}

function newGroupTarget(
  byGroup: Map<string, Set<string>>,
  group: string,
  span: TextOffsetRange,
  reveal: 'touch' | 'inside',
): boolean {
  const key = `${span.start}:${span.end}:${reveal}`
  const existing = byGroup.get(group)
  if (!existing) {
    byGroup.set(group, new Set([key]))
    return true
  }
  if (existing.has(key)) return false
  existing.add(key)
  return true
}

function addRevealMember(
  groups: Map<string, InlineReplacementRange[]>,
  range: InlineReplacementRange,
): void {
  if (range.groupId === undefined || range.insertion) return
  const members = groups.get(range.groupId)
  if (members) members.push(range)
  else groups.set(range.groupId, [range])
}

function addRevealTarget(
  byRow: Map<number, InlineRevealTarget[]>,
  multiline: InlineRevealTarget[],
  target: InlineRevealTarget,
  startRow: number,
  endRow: number,
): void {
  if (startRow !== endRow) {
    multiline.push(target)
    return
  }
  const targets = byRow.get(startRow)
  if (targets) targets.push(target)
  else byRow.set(startRow, [target])
}

function collectTouchedTargets(
  map: InlineMap,
  index: InlineRevealIndex,
  selection: TextOffsetRange,
  revealed: Set<InlineRevealTarget>,
): void {
  const start = clampOffset(map.snapshot, Math.min(selection.start, selection.end))
  const end = clampOffset(map.snapshot, Math.max(selection.start, selection.end))
  const first = offsetToPoint(map.snapshot, start).row
  const last = offsetToPoint(map.snapshot, end).row
  const collect = (target: InlineRevealTarget) => {
    if (spanRevealedBy(target.span, selection, target.reveal)) revealed.add(target)
  }
  if (last - first > index.targetsByRow.size) {
    for (const [row, targets] of index.targetsByRow) {
      if (row < first || row > last) continue
      for (const target of targets) collect(target)
    }
  } else {
    for (let row = first; row <= last; row += 1) {
      for (const target of index.targetsByRow.get(row) ?? []) collect(target)
    }
  }
  for (
    let at = firstMultilineEndAtOrAfter(index.multilineMaxEnds, start);
    at < index.multiline.length;
    at += 1
  ) {
    const target = index.multiline[at]!
    if (target.span.start > end) break
    collect(target)
  }
}

function firstMultilineEndAtOrAfter(ends: readonly number[], offset: number): number {
  let low = 0
  let high = ends.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (ends[middle]! < offset) low = middle + 1
    else high = middle
  }
  return low
}

function affectedRevealRows(
  index: InlineRevealIndex,
  dropped: ReadonlySet<InlineReplacementRange>,
) {
  const rows = new Set(Array.from(dropped, (range) => range.startPoint.row))
  const primary = new Set(Array.from(dropped).filter(isPrimaryRange))
  const visitedGroups = new Set<string>()
  for (const range of primary) {
    const row = range.startPoint.row
    rows.add(row)
    includeGroup(index, range, visitedGroups, primary)
    for (const candidate of index.candidates.get(row) ?? []) {
      if (candidate.startOffset >= range.endOffset) break
      if (!isPrimaryRange(candidate) || candidate.endOffset <= range.startOffset) continue
      primary.add(candidate)
    }
  }
  return { rows, primary }
}

function includeGroup(
  index: InlineRevealIndex,
  range: InlineReplacementRange,
  visited: Set<string>,
  candidates: Set<InlineReplacementRange>,
): void {
  if (range.groupId === undefined || visited.has(range.groupId)) return
  visited.add(range.groupId)
  for (const member of index.groups.get(range.groupId) ?? []) {
    if (isPrimaryRange(member)) candidates.add(member)
  }
}

function survivesReveal(
  index: InlineRevealIndex,
  dropped: ReadonlySet<InlineReplacementRange>,
  conflicts: ReadonlySet<InlineReplacementRange>,
  range: InlineReplacementRange,
): boolean {
  if (dropped.has(range)) return false
  return !isPrimaryRange(range) || conflicts.has(range) || (index.accepted?.has(range) ?? true)
}

const isPrimaryRange = (range: InlineReplacementRange): boolean =>
  !range.insertion && !range.passthrough

function projectInlineReveal(
  base: InlineMap,
  affected: ReadonlySet<number>,
  dropped: ReadonlySet<InlineReplacementRange>,
  winners: readonly InlineReplacementRange[],
  revealed: ReadonlySet<InlineRevealTarget>,
): InlineMap {
  const replacements = rowReplacementIndex(winners)
  let rows: InlineMap['rowReplacements'] | undefined
  let ranges: InlineMap['ranges'] | undefined
  let candidates: InlineMap['candidates'] | undefined
  const map: InlineMap = {
    snapshot: base.snapshot,
    get candidates() {
      return (candidates ??= base.candidates.filter((range) => !dropped.has(range)))
    },
    get ranges() {
      if (ranges) return ranges
      const next = base.ranges
        .filter((range) => !affected.has(range.startPoint.row))
        .concat(winners)
      next.sort(inlineRangeOrder)
      ranges = next
      return next
    },
    get rowReplacements() {
      if (rows) return rows
      const combined = new Map(base.rowReplacements)
      for (const row of affected) {
        const replacement = replacements.get(row)
        if (replacement) combined.set(row, replacement)
        else combined.delete(row)
      }
      return (rows = combined)
    },
  }
  revealProjections.set(map, { base, affected, replacements, revealed })
  return map
}

export function inlineRowsAffectedByReveal(
  before: InlineMap | null,
  after: InlineMap | null,
): ReadonlySet<number> | undefined {
  if (!before || !after) return undefined
  const first = revealProjections.get(before)
  const second = revealProjections.get(after)
  if ((first?.base ?? before) !== (second?.base ?? after)) return undefined
  const rows = new Set(first?.affected)
  for (const row of second?.affected ?? []) rows.add(row)
  return rows
}

export function inlineCandidateRows(map: InlineMap): Iterable<number> {
  const base = revealProjections.get(map)?.base ?? map
  if (base.ranges === base.candidates) return base.rowReplacements.keys()
  return inlineCandidateRowIndex(base).keys()
}

export function inlineReplacementsForBufferRow(
  map: InlineMap,
  bufferRow: number,
): readonly InlineReplacement[] {
  const reveal = revealProjections.get(map)
  if (!reveal) return map.rowReplacements.get(bufferRow) ?? EMPTY_REPLACEMENTS
  const rows = reveal.affected.has(bufferRow) ? reveal.replacements : reveal.base.rowReplacements
  return rows.get(bufferRow) ?? EMPTY_REPLACEMENTS
}

export function inlineMapHasHiddenMarkers(map: InlineMap | null): boolean {
  if (!map) return false
  const base = revealProjections.get(map)?.base ?? map
  const cached = hiddenMarkerMaps.get(base)
  if (cached !== undefined) return cached
  const hasMarkers = base.candidates.some(hiddenForNavigation)
  hiddenMarkerMaps.set(base, hasMarkers)
  return hasMarkers
}

export function skipHiddenInlineMarkers(
  map: InlineMap | null,
  offset: number,
  direction: 'backward' | 'forward',
): number {
  if (!map || !inlineMapHasHiddenMarkers(map)) return offset
  const { row, column } = offsetToPoint(map.snapshot, clampOffset(map.snapshot, offset))
  const replacements = inlineReplacementsForBufferRow(map, row)
  let target = column
  if (direction === 'forward') {
    for (const span of replacements) {
      if (span.startColumn > target) break
      if (span.hiddenForNavigation && span.endColumn > target) target = span.endColumn
    }
  } else {
    for (let index = replacements.length - 1; index >= 0; index -= 1) {
      const span = replacements[index]!
      if (span.endColumn < target) break
      if (span.hiddenForNavigation && span.startColumn < target) target = span.startColumn
    }
  }
  return offset + target - column
}

export const inlineRowForBufferRow = (
  map: InlineMap,
  bufferRow: number,
  sourceText: string,
): MaterializedInlineRow =>
  createInlineRow(sourceText, inlineReplacementsForBufferRow(map, bufferRow))

export const bufferPointToInlinePoint = (
  row: InlineRow,
  point: Point,
  bias: TransformBias = 'nearest',
): InlinePoint =>
  asInlinePoint({ row: point.row, column: sourceColumnToInlineColumn(row, point.column, bias) })

export const inlinePointToBufferPoint = (
  row: InlineRow,
  point: InlinePoint,
  bias: TransformBias = 'nearest',
): Point => ({ row: point.row, column: inlineColumnToSourceColumn(row, point.column, bias) })

export const inlineMapFromRanges = (
  snapshot: PieceTableSnapshot,
  ranges: readonly InlineReplacementRange[],
  source = snapshot,
): InlineMap => {
  const candidates = resolveInlineCandidates(snapshot, ranges, source)
  const accepted = arbitrateInlineRanges(snapshot, candidates)

  return { snapshot, candidates, ranges: accepted, rowReplacements: rowReplacementIndex(accepted) }
}

/**
 * Replacements do not absorb edits at their edges: the start anchors right and the end anchors left,
 * so text typed immediately before or after `**bold**` lands outside the hidden markers rather than
 * inside them. This is deliberately the opposite of FoldMap, whose ranges grow at their boundaries.
 */
const inlineRangeFromSpec = (
  snapshot: PieceTableSnapshot,
  spec: InlineReplacementSpec,
  source?: { readonly order: number; readonly priority: number },
  scoped = false,
): InlineReplacementRange | null => {
  const startOffset = clampOffset(snapshot, Math.min(spec.startIndex, spec.endIndex))
  const endOffset = clampOffset(snapshot, Math.max(spec.startIndex, spec.endIndex))
  const insertion = spec.insertion === true
  // Zero width is phantom text at a point, so it survives only where the spec asked for one: an empty
  // span from a grammar is still dropped, and an insertion given a span is a contradiction.
  if (insertion !== (endOffset === startOffset)) return null
  if (spec.id.length === 0) return null

  const passthrough = spec.passthrough === true && !insertion && !spec.render && !spec.atomic
  const scope = source && !scoped ? (id: string) => scopedInlineId(source.order, id) : null
  const anchors = inlineAnchorPair(snapshot, startOffset, endOffset, passthrough)
  if (!anchors) return null
  const revealAnchors = spec.revealRange
    ? inlineAnchorPair(snapshot, spec.revealRange.start, spec.revealRange.end)
    : null
  if (spec.revealRange && !revealAnchors) return null

  return {
    id: scope?.(spec.id) ?? spec.id,
    start: anchors.start,
    end: anchors.end,
    startOffset,
    endOffset,
    startPoint: offsetToPoint(snapshot, startOffset),
    endPoint: offsetToPoint(snapshot, endOffset),
    text: passthrough ? '' : spec.text,
    ...(passthrough ? { passthrough: true } : {}),
    ...((spec.priority ?? source?.priority) === undefined
      ? {}
      : { priority: spec.priority ?? source?.priority }),
    ...(source ? { sourceOrder: source.order } : {}),
    ...(insertion ? { insertion: true } : {}),
    ...(spec.className === undefined ? {} : { className: spec.className }),
    ...(spec.cursorStops === undefined ? {} : { cursorStops: spec.cursorStops }),
    ...(spec.kind === undefined ? {} : { kind: spec.kind }),
    ...(spec.groupId === undefined ? {} : { groupId: scope?.(spec.groupId) ?? spec.groupId }),
    ...(spec.wrap === undefined ? {} : { wrap: spec.wrap }),
    ...(spec.wrapStyleRuns === undefined ? {} : { wrapStyleRuns: spec.wrapStyleRuns }),
    ...(spec.render === undefined ? {} : { render: spec.render }),
    ...(spec.reveal === undefined ? {} : { reveal: spec.reveal }),
    ...(revealAnchors && spec.revealRange
      ? { revealRange: { ...revealAnchors, offsets: spec.revealRange } }
      : {}),
    ...(spec.atomic === true ? { atomic: true } : {}),
    ...(spec.delimiter === true ? { delimiter: true } : {}),
    ...(spec.key === undefined ? {} : { key: scope?.(spec.key) ?? spec.key }),
    ...(spec.metadata === undefined ? {} : { metadata: spec.metadata }),
  }
}

const scopedInlineId = (order: number, id: string): string => `${order}:${id}`

const inlineAnchorPair = (
  snapshot: PieceTableSnapshot,
  startOffset: number,
  endOffset: number,
  growEnd = false,
): { readonly start: PieceTableAnchor; readonly end: PieceTableAnchor } | null => {
  try {
    return {
      start: anchorAfter(snapshot, startOffset),
      end: growEnd ? anchorAfter(snapshot, endOffset) : anchorBefore(snapshot, endOffset),
    }
  } catch {
    // anchorAt rejects offsets that split a surrogate pair. A replacement that cannot be anchored is
    // dropped so one bad range from a grammar cannot throw through the transform layer.
    return null
  }
}

function resolveInlineCandidates(
  snapshot: PieceTableSnapshot,
  ranges: readonly InlineReplacementRange[],
  source: PieceTableSnapshot,
): readonly InlineReplacementRange[] {
  const candidates: InlineReplacementRange[] = []
  const brokenGroups = new Set<string>()
  for (const prior of ranges) {
    const range = snapshot === source ? prior : resolveInlineRange(snapshot, prior)
    if (range && !range.text.includes('\n')) {
      if (range.startPoint.row === range.endPoint.row) candidates.push(range)
      else if (range.passthrough) candidates.push(...splitInlineRange(snapshot, range))
      else if (range.groupId !== undefined) brokenGroups.add(range.groupId)
    } else if (prior.groupId !== undefined && !prior.insertion) {
      brokenGroups.add(prior.groupId)
    }
  }
  const kept =
    brokenGroups.size === 0
      ? candidates
      : candidates.filter(
          (range) => Boolean(range.insertion) || !brokenGroups.has(range.groupId ?? ''),
        )
  kept.sort(inlineRangeOrder)
  return kept
}

function splitInlineRange(
  snapshot: PieceTableSnapshot,
  range: InlineReplacementRange,
): readonly InlineReplacementRange[] {
  const parts: InlineReplacementRange[] = []
  for (let row = range.startPoint.row; row <= range.endPoint.row; row += 1) {
    const line = lineRange(snapshot, row)
    const start = Math.max(line.start, range.startOffset)
    const end = Math.min(line.end, range.endOffset)
    if (start >= end) continue
    const part = slicedInlineRange(snapshot, range, start, end, row, line.start)
    parts.push(parts.length === 0 ? { ...part, id: range.id } : part)
  }
  return parts
}

const insertionOrder = (range: InlineReplacementRange): number =>
  isPhantomInlineRange(range) ? 0 : 1

const inlineRangeOrder = (left: InlineReplacementRange, right: InlineReplacementRange): number =>
  left.startOffset - right.startOffset ||
  insertionOrder(left) - insertionOrder(right) ||
  right.endOffset - left.endOffset ||
  left.id.localeCompare(right.id)

const inlinePriorityOrder = (left: InlineReplacementRange, right: InlineReplacementRange): number =>
  (right.priority ?? 0) - (left.priority ?? 0) || (left.sourceOrder ?? 0) - (right.sourceOrder ?? 0)

function arbitrateInlineRanges(
  snapshot: PieceTableSnapshot,
  candidates: readonly InlineReplacementRange[],
): readonly InlineReplacementRange[] {
  if (inlineRangesDisjoint(candidates)) return candidates

  const byRow = acceptInlineGroups(candidates)
  const insertions = candidates.filter(
    (range) => range.insertion && !insertionCovered(byRow, range),
  )
  const insertionRows = rangesByRow(insertions)
  const styles = candidates.filter((range) => range.passthrough)
  styles.sort((left, right) => inlinePriorityOrder(left, right) || inlineRangeOrder(left, right))
  for (const style of styles) {
    const row = style.startPoint.row
    const occupied = inlineRangesForRow(byRow, row)
    const fragments = carveInlineRange(snapshot, style, occupied, insertionRows.get(row) ?? [])
    for (const fragment of fragments) insertInlineRange(occupied, fragment)
  }

  const arbitrated = Array.from(byRow.values()).flat().concat(insertions)
  arbitrated.sort(inlineRangeOrder)
  return arbitrated
}

function inlineRangesDisjoint(ranges: readonly InlineReplacementRange[]): boolean {
  let end = -1
  for (const range of ranges) {
    if (range.startOffset < end) return false
    end = range.endOffset
  }
  return true
}

type InlineRows = Map<number, InlineReplacementRange[]>

function rangesByRow(ranges: readonly InlineReplacementRange[]): InlineRows {
  const byRow: InlineRows = new Map()
  let lastRow = -1
  let bucket: InlineReplacementRange[] | undefined
  for (const range of ranges) {
    const row = range.startPoint.row
    if (row !== lastRow || !bucket) {
      lastRow = row
      bucket = inlineRangesForRow(byRow, row)
    }
    bucket.push(range)
  }
  return byRow
}

function inlineRangesForRow(byRow: InlineRows, row: number): InlineReplacementRange[] {
  const existing = byRow.get(row)
  if (existing) return existing
  const ranges: InlineReplacementRange[] = []
  byRow.set(row, ranges)
  return ranges
}

function acceptInlineGroups(candidates: readonly InlineReplacementRange[]): InlineRows {
  const groups = inlinePrimaryGroups(candidates)
  const accepted: InlineRows = new Map()
  for (const group of groups) {
    if (
      !inlineRangesDisjoint(group.members) ||
      group.members.some((range) => rangeOverlaps(accepted, range))
    )
      continue
    for (const range of group.members) {
      insertInlineRange(inlineRangesForRow(accepted, range.startPoint.row), range)
    }
  }
  return accepted
}

function inlinePrimaryGroups(candidates: readonly InlineReplacementRange[]) {
  const membersById = new Map<string, InlineReplacementRange[]>()
  const groups: InlineReplacementRange[][] = []
  for (const range of candidates) {
    if (range.insertion || range.passthrough) continue
    const members = range.groupId === undefined ? undefined : membersById.get(range.groupId)
    if (members) {
      members.push(range)
      continue
    }
    const group = [range]
    groups.push(group)
    if (range.groupId !== undefined) membersById.set(range.groupId, group)
  }
  const ranked = groups.map((members) => ({
    members,
    priority: members.reduce((max, range) => Math.max(max, range.priority ?? 0), -Infinity),
    length: members.reduce((sum, range) => sum + range.endOffset - range.startOffset, 0),
    first: members[0]!,
  }))
  ranked.sort(
    (left, right) =>
      right.priority - left.priority ||
      (left.first.sourceOrder ?? 0) - (right.first.sourceOrder ?? 0) ||
      left.first.startOffset - right.first.startOffset ||
      right.length - left.length ||
      left.first.id.localeCompare(right.first.id),
  )
  return ranked
}

function rangeOverlaps(byRow: InlineRows, range: InlineReplacementRange): boolean {
  const row = byRow.get(range.startPoint.row)
  if (!row) return false
  const next = row[firstInlineEndAfter(row, range.startOffset)]
  return next !== undefined && next.startOffset < range.endOffset
}

function insertionCovered(byRow: InlineRows, range: InlineReplacementRange): boolean {
  const row = byRow.get(range.startPoint.row)
  if (!row) return false
  const next = row[firstInlineEndAfter(row, range.startOffset)]
  return next !== undefined && next.startOffset < range.startOffset
}

function insertInlineRange(row: InlineReplacementRange[], range: InlineReplacementRange): void {
  row.splice(firstInlineEndAfter(row, range.startOffset), 0, range)
}

function firstInlineEndAfter(ranges: readonly InlineReplacementRange[], offset: number): number {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (ranges[middle]!.endOffset <= offset) low = middle + 1
    else high = middle
  }
  return low
}

function carveInlineRange(
  snapshot: PieceTableSnapshot,
  range: InlineReplacementRange,
  occupied: readonly InlineReplacementRange[],
  insertions: readonly InlineReplacementRange[],
): readonly InlineReplacementRange[] {
  const { endOffset, startOffset, startPoint } = range
  const parts: InlineReplacementRange[] = []
  let start = startOffset
  let point = firstInlineEndAfter(insertions, start)
  const appendGap = (end: number) => {
    while (point < insertions.length && insertions[point]!.startOffset < end) {
      const offset = insertions[point++]!.startOffset
      appendPart(offset)
    }
    appendPart(end)
  }
  const appendPart = (end: number) => {
    if (start >= end) return
    parts.push(
      start === startOffset && end === endOffset
        ? range
        : slicedInlineRange(
            snapshot,
            range,
            start,
            end,
            startPoint.row,
            startOffset - startPoint.column,
          ),
    )
    start = end
  }
  for (let index = firstInlineEndAfter(occupied, start); index < occupied.length; index += 1) {
    const block = occupied[index]!
    if (block.startOffset >= endOffset) break
    appendGap(block.startOffset)
    start = block.endOffset
  }
  if (start < endOffset) appendGap(endOffset)
  return parts
}

function slicedInlineRange(
  snapshot: PieceTableSnapshot,
  range: InlineReplacementRange,
  startOffset: number,
  endOffset: number,
  row: number,
  lineStart: number,
): InlineReplacementRange {
  return {
    ...range,
    id: `${range.id}@${startOffset}:${endOffset}`,
    start: anchorAfter(snapshot, startOffset),
    end: anchorAfter(snapshot, endOffset),
    startOffset,
    endOffset,
    startPoint: { row, column: startOffset - lineStart },
    endPoint: { row, column: endOffset - lineStart },
  }
}

const resolveInlineRange = (
  snapshot: PieceTableSnapshot,
  range: InlineReplacementRange,
): InlineReplacementRange | null => {
  const start = resolveAnchor(snapshot, range.start)
  const end = resolveAnchor(snapshot, range.end)
  if (start.liveness === 'deleted' || end.liveness === 'deleted') return null

  const offsets = resolvedInlineOffsets(range, start.offset, end.offset)
  if (!offsets) return null
  const revealRange = resolveRevealRange(snapshot, range.revealRange)
  if (range.revealRange && !revealRange) return null

  return {
    ...range,
    ...(revealRange ? { revealRange } : {}),
    startOffset: offsets.start,
    endOffset: offsets.end,
    startPoint: offsetToPoint(snapshot, offsets.start),
    endPoint: offsetToPoint(snapshot, offsets.end),
  }
}

function resolveRevealRange(
  snapshot: PieceTableSnapshot,
  range: InlineReplacementRange['revealRange'],
): InlineReplacementRange['revealRange'] {
  if (!range) return undefined
  const start = resolveAnchor(snapshot, range.start),
    end = resolveAnchor(snapshot, range.end)
  if (start.liveness === 'deleted' || end.liveness === 'deleted') return undefined
  return { ...range, offsets: { start: start.offset, end: end.offset } }
}

/**
 * Typing at an insertion's point pulls its two ends apart, since they carry the same opposing biases
 * a substitution's do. Collapsing back onto the earlier one keeps the phantom text where it stood and
 * leaves the typed characters beyond it, instead of letting the run grow over them.
 */
const resolvedInlineOffsets = (
  range: InlineReplacementRange,
  startOffset: number,
  endOffset: number,
): { readonly start: number; readonly end: number } | null => {
  if (range.insertion === true) {
    const offset = Math.min(startOffset, endOffset)
    return { start: offset, end: offset }
  }

  if (endOffset <= startOffset) return null
  return { start: startOffset, end: endOffset }
}

const rowReplacementIndex = (
  ranges: readonly InlineReplacementRange[],
): ReadonlyMap<number, readonly InlineReplacement[]> => {
  const index = new Map<number, InlineReplacement[]>()
  const keys = new Set<string>()

  for (const range of ranges) {
    // One node cannot paint in two places, so a repeated key falls back to the replacement's id.
    const key = range.key === undefined || keys.has(range.key) ? undefined : range.key
    if (key !== undefined) keys.add(key)
    const replacement = inlineReplacementFromRange(range, key)
    replacementsAtBufferRow(index, range.startPoint.row).push(replacement)
  }

  return index
}

const replacementsAtBufferRow = (
  index: Map<number, InlineReplacement[]>,
  bufferRow: number,
): InlineReplacement[] => {
  const existing = index.get(bufferRow)
  if (existing) return existing

  const replacements: InlineReplacement[] = []
  index.set(bufferRow, replacements)
  return replacements
}

const inlineReplacementFromRange = (
  range: InlineReplacementRange,
  key: string | undefined,
): InlineReplacement => ({
  id: range.id,
  startColumn: range.startPoint.column,
  endColumn: range.endPoint.column,
  text: range.text,
  ...(hiddenForNavigation(range) ? { hiddenForNavigation: true } : {}),
  ...(range.insertion === undefined ? {} : { insertion: range.insertion }),
  ...(range.passthrough ? { passthrough: true } : {}),
  ...(range.className === undefined ? {} : { className: range.className }),
  ...(range.cursorStops === undefined ? {} : { cursorStops: range.cursorStops }),
  ...(range.kind === undefined ? {} : { kind: range.kind }),
  ...(range.wrap === undefined ? {} : { wrap: range.wrap }),
  ...(range.wrapStyleRuns === undefined ? {} : { wrapStyleRuns: range.wrapStyleRuns }),
  ...(range.render === undefined ? {} : { render: range.render }),
  ...(key === undefined ? {} : { key }),
  ...(range.metadata === undefined ? {} : { metadata: range.metadata }),
})

function hiddenForNavigation(range: InlineReplacementRange): boolean {
  return (
    range.reveal === 'never' &&
    !range.text &&
    !range.render &&
    !range.passthrough &&
    !range.insertion
  )
}

const invalidateInlineMapEdit = (
  map: InlineMap,
  edit: PieceTableEdit,
  nextMap: InlineMap,
): readonly InlineMapInvalidatedRange[] => {
  if (isEditAbsorbedByHiddenRange(map, edit, nextMap)) return []

  const touched = map.ranges
    .filter((range) => editTouchesInlineRange(edit, range))
    .map((range) => touchedRangeInvalidation(range, nextMap))

  return mergeInlineInvalidations(touched.concat([externalEditInvalidation(map, edit)]))
}

/**
 * An edit wholly inside a hidden span changes no display column on any row, so the layer above has
 * nothing to repaint. This is the inline analogue of FoldMap absorbing edits inside a fold interior.
 */
const isEditAbsorbedByHiddenRange = (
  map: InlineMap,
  edit: PieceTableEdit,
  nextMap: InlineMap,
): boolean => {
  if (countLineBreaks(edit.text) !== 0) return false

  return map.ranges.some((range) => {
    if (range.passthrough || range.text.length !== 0) return false
    if (edit.from <= range.startOffset) return false
    if (edit.to >= range.endOffset) return false
    return inlineRangeSurvives(nextMap, range)
  })
}

const touchedRangeInvalidation = (
  range: InlineReplacementRange,
  nextMap: InlineMap,
): InlineMapInvalidatedRange => ({
  start: asInlinePoint({ row: range.startPoint.row, column: 0 }),
  end: asInlinePoint({ row: range.startPoint.row + 1, column: 0 }),
  // The inline layer never adds or removes rows; row deltas ride on the external-edit invalidation.
  lineCountDelta: 0,
  reason: inlineRangeSurvives(nextMap, range) ? 'replacement-changed' : 'replacement-dropped',
})

const externalEditInvalidation = (
  map: InlineMap,
  edit: PieceTableEdit,
): InlineMapInvalidatedRange => {
  const start = offsetToPoint(map.snapshot, edit.from)
  const end = offsetToPoint(map.snapshot, edit.to)

  return {
    start: asInlinePoint({ row: start.row, column: 0 }),
    end: asInlinePoint({ row: end.row + 1, column: 0 }),
    lineCountDelta: countLineBreaks(edit.text) - (end.row - start.row),
    reason: 'external-edit',
  }
}

const editTouchesInlineRange = (edit: PieceTableEdit, range: InlineReplacementRange): boolean => {
  if (edit.to < range.startOffset) return false
  return edit.from <= range.endOffset
}

const inlineRangeSurvives = (map: InlineMap, range: InlineReplacementRange): boolean =>
  map.ranges.some((candidate) => candidate.id === range.id)

/**
 * An insertion stands in for no source text, so there is nothing under it a caret could ask to see.
 * It takes no part in reveal at all: it neither unhides on contact, nor widens the span of a group it
 * decorates, nor goes away with that group — a hint that blinked out as the caret passed would read
 * as a rendering fault.
 */
const isPhantomInlineRange = (range: InlineReplacementRange): boolean => range.insertion === true

const spanRevealedBy = (
  span: TextOffsetRange,
  target: TextOffsetRange,
  reveal: 'touch' | 'inside',
): boolean => {
  const low = Math.min(target.start, target.end)
  const high = Math.max(target.start, target.end)
  if (reveal === 'touch') return high >= span.start && low <= span.end
  // A caret needs to sit strictly between the edges; a selection needs to overlap the interior.
  if (low === high) return low > span.start && low < span.end
  return high > span.start && low < span.end
}

const mergeInlineInvalidations = (
  invalidations: InlineMapInvalidatedRange[],
): readonly InlineMapInvalidatedRange[] => {
  invalidations.sort((left, right) => left.start.row - right.start.row)
  const merged: InlineMapInvalidatedRange[] = []

  for (const invalidation of invalidations) {
    appendInlineInvalidation(merged, invalidation)
  }

  return merged
}

const appendInlineInvalidation = (
  invalidations: InlineMapInvalidatedRange[],
  invalidation: InlineMapInvalidatedRange,
): void => {
  const previous = invalidations.at(-1)
  if (!previous || invalidation.start.row > previous.end.row) {
    invalidations.push(invalidation)
    return
  }

  invalidations[invalidations.length - 1] = {
    start: previous.start,
    end: previous.end.row >= invalidation.end.row ? previous.end : invalidation.end,
    lineCountDelta: previous.lineCountDelta + invalidation.lineCountDelta,
    reason: strongerInvalidationReason(previous.reason, invalidation.reason),
  }
}

const INVALIDATION_REASON_RANK: Record<InlineMapInvalidationReason, number> = {
  'external-edit': 0,
  'replacement-changed': 1,
  'replacement-dropped': 2,
}

/** Merging must not bury why a row changed; the most specific reason wins. */
const strongerInvalidationReason = (
  left: InlineMapInvalidationReason,
  right: InlineMapInvalidationReason,
): InlineMapInvalidationReason =>
  INVALIDATION_REASON_RANK[right] > INVALIDATION_REASON_RANK[left] ? right : left

const countLineBreaks = (text: string): number => {
  let count = 0

  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\n') count++
  }

  return count
}

const clampOffset = (snapshot: PieceTableSnapshot, offset: number): number =>
  Math.max(0, Math.min(offset, snapshot.length))

const asInlinePoint = (point: Point): InlinePoint => point as InlinePoint
