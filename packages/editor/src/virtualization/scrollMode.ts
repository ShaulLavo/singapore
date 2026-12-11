// A leaf module: the viewport virtualizers read the scroll mode and the view types import them.
export const VirtualizedTextViewScrollMode = {
  virtualized: 'virtualized',
  static: 'static',
  content: 'content',
} as const
export type VirtualizedTextViewScrollMode =
  (typeof VirtualizedTextViewScrollMode)[keyof typeof VirtualizedTextViewScrollMode]
