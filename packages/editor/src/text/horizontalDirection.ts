/** A horizontal direction or side on a visual row. */
export const HorizontalDirection = { left: 'left', right: 'right' } as const
export type HorizontalDirection = (typeof HorizontalDirection)[keyof typeof HorizontalDirection]
