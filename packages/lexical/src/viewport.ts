import {
  type EditorDisposable,
  type EditorSyntaxRange,
  EditorTokenStore,
  type PackedEditorTokens,
  type TextReadSnapshot,
} from '@singapore-editor/core'
import type { EditorPlugin, EditorViewportHighlightRequest } from '@singapore-editor/dom'
import {
  startState,
  type LexicalLanguage,
  type Scanner,
  type ResolveLanguage,
  type LexicalOptions,
  type ScanState,
} from './language'
import { Runs } from './runs'

export type LexicalPluginOptions = LexicalOptions & {
  /** By default the lexer also supplies rich copy and settles the initial paint when used alone. */
  readonly mode?: 'standalone' | 'preview'
}

const BLOCK_LINES = 8
// A call can supply its color to several lines of arguments in a VS Code theme.
// Keep more of the expression together, within the same total read budget.
const THEMED_BLOCK_LINES = 24
const MAX_INPUT = 16_384
const MAX_CONTEXT = 2_048
const MAX_BLOCKS = 128
const MAX_SAVED_SCOPES = 128

type Block = {
  readonly start: number
  readonly text: string
  readonly before: ScanState
  readonly after: ScanState
  readonly runs: Runs
}

type Frame<T> = {
  readonly ranges: readonly EditorSyntaxRange[]
  readonly tokens: T
  readonly checkpoints: Map<number, ScanState>
}

function sameState(a: ScanState, b: ScanState): boolean {
  return (
    a.previous === b.previous &&
    a.blockComment === b.blockComment &&
    a.continued === b.continued &&
    a.stack.length === b.stack.length &&
    a.stack.every((scope, i) => scope === b.stack[i])
  )
}

function sameRanges(a: readonly EditorSyntaxRange[], b: readonly EditorSyntaxRange[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (range, i) => range.startIndex === b[i]!.startIndex && range.endIndex === b[i]!.endIndex,
    )
  )
}

function scanBlock(
  window: ScanWindow,
  row: number,
  start: number,
  end: number,
  before: ScanState,
): Block {
  const previous = window.previous.get(row)
  const unchanged =
    window.sameSnapshot && previous?.start === start && previous.text.length === end - start
  const text = unchanged ? previous.text : window.text.readRange(start, end)
  if (previous && previous.text === text && sameState(previous.before, before)) {
    return previous.start === start ? previous : { ...previous, start }
  }
  const after = { ...before, stack: before.stack.slice() }
  const runs = new Runs(text.length)
  window.language(text, after, runs)
  // A sequence of unclosed delimiters must not grow every later checkpoint.
  if (after.stack.length > MAX_SAVED_SCOPES) after.stack = after.stack.slice(-MAX_SAVED_SCOPES)
  return { start, text, before, after, runs }
}

type ScanWindow = {
  readonly sameSnapshot: boolean
  readonly text: TextReadSnapshot
  readonly language: Scanner
  readonly blockLines: number
  readonly runs: Runs
  readonly previous: Map<number, Block>
  readonly blocks: Map<number, Block>
  readonly checkpoints: Map<number, ScanState>
  remaining: number
  contextUnits: number
  contextBlocks: number
}

function blockAt(window: ScanWindow, offset: number) {
  return Math.floor(window.text.lineAt(offset) / window.blockLines)
}

// Reserve each request before spending budget on earlier lines or gaps.
// Two distant pieces of the same block can require separate reads.
function reserveRanges(window: ScanWindow, ranges: readonly EditorSyntaxRange[]) {
  for (const { startIndex, endIndex } of ranges) {
    if (endIndex <= startIndex) continue
    if (window.contextBlocks > 0)
      window.contextBlocks -= blockAt(window, endIndex - 1) - blockAt(window, startIndex) + 1
    window.contextUnits -= endIndex - startIndex
    if (window.contextUnits <= 0) break
  }
  window.contextUnits = Math.max(0, window.contextUnits)
  window.contextBlocks = Math.max(0, window.contextBlocks)
}

function shareContext(window: ScanWindow, end: number, next: number) {
  const units = next - end
  if (units > MAX_CONTEXT || units > window.contextUnits) return false
  const blocks = Math.max(0, blockAt(window, next) - blockAt(window, end - 1) - 1)
  if (blocks > window.contextBlocks) return false
  window.contextBlocks -= blocks
  window.contextUnits -= units
  return true
}

function scanRange(window: ScanWindow, range: EditorSyntaxRange) {
  const { text, checkpoints, blockLines } = window
  const first = text.lineAt(range.startIndex)
  const aligned = first - (first % blockLines)
  let row = aligned
  const contextUnits = Math.min(MAX_CONTEXT, window.contextUnits)
  const earliest = Math.max(0, range.startIndex - contextUnits)
  // Reuse known state for an overlapping scroll. On a jump, start a little earlier
  // without walking back through the file to find a comment or template opener.
  if (aligned && !checkpoints.has(text.lineStart(row))) {
    const context = text.lineAt(earliest)
    row = Math.max(
      aligned - window.contextBlocks * blockLines,
      Math.min(aligned, Math.ceil(context / blockLines) * blockLines),
    )
  }
  let start = Math.max(earliest, text.lineStart(row))
  window.contextUnits -= range.startIndex - start
  window.contextBlocks -= (aligned - row) / blockLines
  let state = checkpoints.get(start) ?? startState()
  while (start < range.endIndex && window.remaining > 0 && window.blocks.size < MAX_BLOCKS) {
    const endRow = row + blockLines
    const boundary = endRow < text.lineCount ? text.lineStart(endRow) : text.length
    const end = Math.min(boundary, start + window.remaining, range.endIndex)
    if (end <= start) break
    const block = scanBlock(window, row, start, end, state)
    window.blocks.set(row, block)
    window.remaining -= end - start
    if (end > range.startIndex) window.runs.append(block.runs, start, range.startIndex)
    state = block.after
    if (end === boundary) checkpoints.set(end, state)
    start = end
    row = endRow
  }
}

// Scan nearby gaps together, since the text between them supplies context
// for the next gap. Clip the result so worker-owned colors stay untouched.
function scanGaps(window: ScanWindow, ranges: readonly EditorSyntaxRange[]) {
  if (ranges.length > 1 || ranges[0]?.startIndex) reserveRanges(window, ranges)
  if (ranges.length === 1) {
    scanRange(window, ranges[0]!)
    return window.runs
  }
  let index = 0
  let joined = false
  while (index < ranges.length && window.remaining > 0 && window.blocks.size < MAX_BLOCKS) {
    const range = ranges[index++]!
    if (range.endIndex <= range.startIndex) continue
    let endIndex = range.endIndex
    const limit = range.startIndex + window.remaining
    while (index < ranges.length && endIndex < limit) {
      const next = ranges[index]!
      if (next.startIndex >= limit || !shareContext(window, endIndex, next.startIndex)) break
      endIndex = Math.max(endIndex, next.endIndex)
      index++
      joined = true
    }
    scanRange(window, { startIndex: range.startIndex, endIndex })
  }
  return joined ? window.runs.clip(ranges) : window.runs
}

/** Keep only the last view. Text equality and incoming state make block reuse safe across edits. */
export class LexicalViewport<T> {
  private frame = new WeakMap<TextReadSnapshot, Frame<T>>()
  private blocks = new Map<number, Block>()
  private language: LexicalLanguage | null = null

  constructor(
    private readonly options: LexicalOptions,
    private readonly resolve: ResolveLanguage,
    private readonly publish: (tokens: PackedEditorTokens) => T,
  ) {}

  highlight({ languageId, filename, textSnapshot, ranges }: EditorViewportHighlightRequest) {
    const selected = this.resolve(
      this.options.language ?? languageId,
      this.options.filename ?? filename,
    )
    if (!selected) return null
    const language = this.options.theme?.resolve(selected) ?? selected
    const sameLanguage =
      this.language?.scan === language.scan && this.language.styles === language.styles
    const last = sameLanguage ? this.frame.get(textSnapshot) : undefined
    if (last && sameRanges(last.ranges, ranges)) return last.tokens

    const window: ScanWindow = {
      sameSnapshot: last !== undefined,
      text: textSnapshot,
      language: language.scan,
      blockLines: language.styles ? THEMED_BLOCK_LINES : BLOCK_LINES,
      runs: new Runs(
        Math.min(MAX_INPUT, (ranges[0]?.endIndex ?? 0) - (ranges[0]?.startIndex ?? 0)),
      ),
      previous: sameLanguage ? this.blocks : new Map(),
      blocks: new Map(),
      checkpoints: last?.checkpoints ?? new Map(),
      remaining: MAX_INPUT,
      contextUnits: MAX_INPUT,
      contextBlocks: MAX_BLOCKS,
    }
    const runs = scanGaps(window, ranges)
    this.language = language
    this.blocks = window.blocks
    const tokens = this.publish(runs.finish(language.styles))
    const checkpoints = window.checkpoints
    while (checkpoints.size > MAX_BLOCKS * 2) checkpoints.delete(checkpoints.keys().next().value!)
    if (!last) this.frame = new WeakMap()
    this.frame.set(textSnapshot, { ranges, tokens, checkpoints })
    return tokens
  }
}

function releaseViewport(registration: EditorDisposable, unsubscribe: () => void) {
  try {
    unsubscribe()
  } finally {
    registration.dispose()
  }
}

export function viewportPlugin(
  options: LexicalPluginOptions,
  resolve: ResolveLanguage,
): EditorPlugin {
  return {
    name: 'lexical',
    activate(context) {
      const viewport = new LexicalViewport(options, resolve, EditorTokenStore.fromPacked)
      const registration = context.registerViewportHighlighter({
        mode: options.mode ?? 'standalone',
        supportsLanguage: (id, filename) =>
          resolve(options.language ?? id, options.filename ?? filename) !== null,
        maxInputLength: MAX_INPUT,
        highlight: (request) => viewport.highlight(request),
      })
      const unsubscribe = options.theme?.subscribe?.(registration.invalidate)
      if (!unsubscribe) return registration
      return { dispose: () => releaseViewport(registration, unsubscribe) }
    },
  }
}
