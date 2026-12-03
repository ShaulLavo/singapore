import type { TextEdit } from '@singapore-editor/core'
import { alignSequences, type AlignedRegion } from '@singapore-editor/dom/internals'

/**
 * The longest replacement still worth re-diffing.
 *
 * Past this the comparison costs more than it saves: a reply that rewrites this much has left
 * almost no anchor, decoration or fold inside the span to preserve, and the diff itself becomes the
 * expensive part of formatting.
 */
export const REDIFF_LENGTH_LIMIT = 100_000

/**
 * How far apart the two texts may be before the alignment is abandoned.
 *
 * One endpoint band per step is kept so the alignment can be walked back, so the memory held grows
 * with the square of this number. A reply differing by more than this is a rewrite rather than a
 * reformat, and is cheaper to apply whole.
 */
const REDIFF_STEP_LIMIT = 400

/**
 * Splits a replacement into edits covering only what differs from the text it overwrites.
 *
 * A formatter answers with the whole document, or a whole line, even when three characters moved.
 * Applying that verbatim rewrites text that did not change, and every anchor, decoration, fold and
 * selection inside the rewritten span dies with it — so the reply is compared against the buffer
 * first and only the differences are handed on.
 *
 * `offset` is where `original` starts in the document, so the returned edits address the buffer.
 */
export function minimalReplacementEdits(
  original: string,
  replacement: string,
  offset: number,
): TextEdit[] {
  if (original === replacement) return []
  if (Math.max(original.length, replacement.length) > REDIFF_LENGTH_LIMIT) {
    return [wholeReplacement(original, replacement, offset)]
  }

  const originalLines = splitAfterLineBreaks(original)
  const replacementLines = splitAfterLineBreaks(replacement)
  const regions = changedLineRegions(originalLines, replacementLines)
  if (!regions) return [wholeReplacement(original, replacement, offset)]

  const originalStarts = lineStartOffsets(originalLines)
  const replacementStarts = lineStartOffsets(replacementLines)

  const edits: TextEdit[] = []
  for (const region of regions) {
    const edit = narrowToDifference(
      original,
      originalStarts[region.originalStart] ?? 0,
      originalStarts[region.originalEnd] ?? original.length,
      replacement.slice(
        replacementStarts[region.modifiedStart] ?? 0,
        replacementStarts[region.modifiedEnd] ?? replacement.length,
      ),
      offset,
    )
    if (edit.from !== edit.to || edit.text.length > 0) edits.push(edit)
  }
  return edits
}

function wholeReplacement(original: string, replacement: string, offset: number): TextEdit {
  return { from: offset, text: replacement, to: offset + original.length }
}

/**
 * Shrinks one region to the characters inside it that differ.
 *
 * Line alignment hands back the whole line an indentation change sits in; dropping what the two
 * sides still share turns that into the handful of characters the formatter actually touched. A
 * boundary steps back off a surrogate pair, because half a code point is not something the rest of
 * the editor can anchor to.
 */
function narrowToDifference(
  original: string,
  from: number,
  to: number,
  text: string,
  offset: number,
): TextEdit {
  const shared = Math.min(to - from, text.length)

  let prefix = 0
  while (prefix < shared && original.charCodeAt(from + prefix) === text.charCodeAt(prefix)) {
    prefix += 1
  }
  if (prefix > 0 && isHighSurrogate(text.charCodeAt(prefix - 1))) prefix -= 1

  let suffix = 0
  while (
    suffix < shared - prefix &&
    original.charCodeAt(to - 1 - suffix) === text.charCodeAt(text.length - 1 - suffix)
  ) {
    suffix += 1
  }
  if (suffix > 0 && isLowSurrogate(text.charCodeAt(text.length - suffix))) suffix -= 1

  return {
    from: offset + from + prefix,
    text: text.slice(prefix, text.length - suffix),
    to: offset + to - suffix,
  }
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/** Lines keep their terminator, so concatenating them back gives the text they came from. */
function splitAfterLineBreaks(text: string): string[] {
  const lines: string[] = []
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) !== 10) continue

    lines.push(text.slice(start, index + 1))
    start = index + 1
  }
  lines.push(text.slice(start))
  return lines
}

function lineStartOffsets(lines: readonly string[]): number[] {
  const starts = [0]
  let offset = 0
  for (const line of lines) {
    offset += line.length
    starts.push(offset)
  }
  return starts
}

/**
 * Aligns two line sequences and returns the runs that do not correspond, or null when they lie
 * further apart than the step limit allows.
 *
 * Lines rather than characters, because a formatter's changes are line-shaped and aligning by line
 * costs a fraction of what aligning by character would; `narrowToDifference` recovers the
 * character-level precision afterwards, as a linear scan of one region. Each distinct line becomes
 * one number, so the alignment compares lines by identity.
 */
function changedLineRegions(
  original: readonly string[],
  replacement: readonly string[],
): AlignedRegion[] | null {
  const lineIds = new Map<string, number>()
  const lineId = (line: string): number => {
    const known = lineIds.get(line)
    if (known !== undefined) return known
    lineIds.set(line, lineIds.size)
    return lineIds.size - 1
  }
  return alignSequences(
    Int32Array.from(original, lineId),
    Int32Array.from(replacement, lineId),
    REDIFF_STEP_LIMIT,
  )
}
