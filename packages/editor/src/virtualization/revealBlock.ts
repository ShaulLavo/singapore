// 'center-if-outside' leaves a target already on screen where the reader is looking
// at it, and centres one that is not: a jump lands with context on both sides.
export const RevealBlock = {
  nearest: 'nearest',
  center: 'center',
  end: 'end',
  centerIfOutside: 'center-if-outside',
} as const
export type RevealBlock = (typeof RevealBlock)[keyof typeof RevealBlock]
