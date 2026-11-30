import './style.css'
import { registerDiffColors } from './theme'

registerDiffColors()

export { createDiffPlugin, DIFF_PLUGIN_NAME, updateDiffPlugin } from './editorDiffPlugin'
export { diffRowAtEvent, type DiffRowHit } from './diffPane'
export { createDiffEditorOptions, type DiffEditorOptions } from './editorOptions'
export type { DiffPreparedSyntax } from './diffSyntax'
export type {
  DiffLiveSource,
  DiffOptions,
  DiffPaneElements,
  DiffPaneOptions,
  DiffPaneProjection,
  DiffPaneSide,
  DiffPaneState,
  DiffPatchSource,
  DiffPlugin,
  DiffProjection,
  DiffRowMapping,
  DiffSnapshotOptions,
  DiffSnapshotSource,
  DiffSource,
  DiffSourceLocation,
  DiffSplitLayout,
  DiffViewMode,
} from './browserTypes'
