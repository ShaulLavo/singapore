import {
  createEmptySyntaxResult,
  EditorTokenStore,
  type BracketInfo,
  type EditorSyntaxCapture,
  type EditorSyntaxRange,
  type EditorSyntaxResult,
  type EditorTheme,
} from '@singapore-editor/core'

/** One token of `color` over the first four characters of `range`, or none for an empty range. */
export function makeTokens(range: EditorSyntaxRange, color: string): EditorTokenStore {
  if (range.endIndex <= range.startIndex) return EditorTokenStore.empty()
  return EditorTokenStore.fromTokens([
    {
      start: range.startIndex,
      end: Math.min(range.endIndex, range.startIndex + 4),
      style: { color },
    },
  ])
}

/** A range answer painted `color`, tagged with the theme identity a color revision compares. */
export function makeRangeResult(
  range: EditorSyntaxRange,
  color: string,
  options: {
    readonly colorKey?: string | null
    readonly theme?: EditorTheme | null
    readonly themeId?: string | null
    readonly partial?: boolean
    readonly coveredRange?: EditorSyntaxRange
    readonly captures?: readonly EditorSyntaxCapture[]
    readonly brackets?: readonly BracketInfo[]
  } = {},
): EditorSyntaxResult {
  const base = createEmptySyntaxResult({ requestedRanges: [range] })
  const coveredRange = options.coveredRange ?? range
  return {
    ...base,
    brackets: options.brackets ?? base.brackets,
    captures: options.captures ?? base.captures,
    colorKey: options.colorKey,
    theme: options.theme,
    themeId: options.themeId,
    tokens: makeTokens(range, color),
    projection: {
      ...base.projection,
      analysis: { kind: options.partial ? 'partial' : 'full', coveredRange },
    },
  }
}
