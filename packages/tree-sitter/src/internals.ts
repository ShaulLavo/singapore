export {
  TreeSitterWorkerClient,
  createDefaultTreeSitterWorker,
  treeSitterBackendForOwner,
  type TreeSitterBackend,
} from './treeSitter/workerClient'
export type { TreeSitterReviewBatchRequest, TreeSitterReviewBatchResult } from './treeSitter/types'
export {
  analyzeLineMergeUnit,
  enclosingMergeUnit,
  lineMergeUnit,
  touchingMergeUnits,
  treeRangeHasErrors,
} from './treeSitter/mergeUnits'
export { parseProjectedTree } from './treeSitter/projection'
export { ownedVscodeTheme } from './treeSitter/themeController'
