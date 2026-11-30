export {
  createDiffProjectionController,
  type DiffProjectionController,
} from './projectionController'
export { createDiffRegionStore } from './regions'
export { annotateInlineChanges } from './inline'
export { joinRenderLines, splitTextLines } from './lines'
export { createTextDiff, parseGitPatch } from './model'
export {
  createSplitProjection,
  createStackedProjection,
  type SplitDiffProjection,
  type StackedDiffProjection,
} from './projection'
export {
  diffSyntaxBackend,
  prepareDiffSyntax,
  PreparedDiffSyntaxSource,
  projectDiffSyntaxTokens,
} from './diffSyntax'
export type {
  DiffSyntaxSourceReader,
  PrepareDiffSyntaxOptions,
  BorrowPreparedDiffSyntax,
  PreparedDiffSyntaxInput,
} from './diffSyntax'
export type { DiffGutterSide } from './gutters'
export type { DiffRegionStore } from './regions'
export type {
  CreateTextDiffOptions,
  DiffFile,
  DiffFileChangeType,
  DiffHunk,
  DiffHunkLine,
  DiffInlineRange,
  DiffLineType,
  DiffRenderRow,
  DiffRenderRowType,
  DiffSyntaxBackend,
  DiffTextFile,
  ParseGitPatchOptions,
} from './types'
