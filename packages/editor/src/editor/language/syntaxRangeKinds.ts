import type { syntaxRangeCoverage } from '@singapore-editor/core/internals'

export const SyntaxRangeCoverage = {
  none: 'none',
  partial: 'partial',
  full: 'full',
} as const satisfies { [K in ReturnType<typeof syntaxRangeCoverage>]: K }

export const EditorSyntaxLoadSource = {
  full: 'full',
  visible: 'visible',
  prefetch: 'prefetch',
  warm: 'warm',
} as const
export type EditorSyntaxLoadSource =
  (typeof EditorSyntaxLoadSource)[keyof typeof EditorSyntaxLoadSource]

// Saved colors can populate the cache without a new parse request.
export const HistorySource = 'history'
