/** `document.visibilityState` values the editor reacts to. */
export const DocumentVisibility = { visible: 'visible', hidden: 'hidden' } as const

/** `document.readyState` values the editor reacts to. */
export const DocumentReadiness = {
  loading: 'loading',
  interactive: 'interactive',
  complete: 'complete',
} as const
