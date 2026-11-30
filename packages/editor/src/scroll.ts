/** Offsets in logical editor pixels. */
export type EditorScrollPosition = {
  readonly top?: number
  readonly left?: number
}

export type EditorScrollIntent = 'explicit' | 'restore'

export const DOCUMENT_START_SCROLL_POSITION = {
  top: 0,
  left: 0,
} satisfies Required<EditorScrollPosition>

export function requestedScrollOffset(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined
  return Math.max(0, value)
}

export function preservedScrollPosition(
  current: Required<EditorScrollPosition>,
  override: EditorScrollPosition | undefined,
): Required<EditorScrollPosition> {
  return {
    top: requestedScrollOffset(override?.top) ?? current.top,
    left: requestedScrollOffset(override?.left) ?? current.left,
  }
}
