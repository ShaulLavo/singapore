import type { EditorVisibleRowSnapshot } from '../../src/plugins'

/** The mounted rows for `lines`, one 20px row per line, with offsets counting each newline. */
export function textRows(lines: readonly string[]): EditorVisibleRowSnapshot[] {
  let offset = 0
  return lines.map((text, index) => {
    const row: EditorVisibleRowSnapshot = {
      bufferRow: index,
      endOffset: offset + text.length,
      height: 20,
      index,
      kind: 'text',
      primaryText: true,
      firstWrapSegment: true,
      source: 'document',
      startOffset: offset,
      text,
      top: index * 20,
      leftSpacerWidth: 0,
      contentCursorLine: false,
      gutterNumberCursorLine: false,
      gutterCursorLineBackgroundLaneIds: [],
      mountedPaintSupport: 'replayable',
      chunks: [],
      foldMarker: null,
    }
    offset += text.length + 1
    return row
  })
}
