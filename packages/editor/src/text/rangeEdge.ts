/** The start or end edge of a range, run or selection. */
export const RangeEdge = { start: 'start', end: 'end' } as const
export type RangeEdge = (typeof RangeEdge)[keyof typeof RangeEdge]
