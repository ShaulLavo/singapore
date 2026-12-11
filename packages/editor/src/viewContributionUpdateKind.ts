/** Why a view contribution's `update` runs. */
export const EditorViewContributionUpdateKind = {
  document: 'document',
  content: 'content',
  tokens: 'tokens',
  selection: 'selection',
  viewport: 'viewport',
  layout: 'layout',
  clear: 'clear',
} as const
export type EditorViewContributionUpdateKind =
  (typeof EditorViewContributionUpdateKind)[keyof typeof EditorViewContributionUpdateKind]
