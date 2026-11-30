import './style.css'
import { registerDiffColors } from './theme'

registerDiffColors()

export { createDiffPlugin, diffRowAtEvent } from './editorDiffPlugin'
export { createDiffEditorOptions } from './editorOptions'
export { createLiveDiffProjection } from './liveProjection'
export type { DiffPlugin, DiffPluginMode, DiffPluginOptions, DiffRowHit } from './editorDiffPlugin'
export type { DiffEditorOptions } from './editorOptions'
export type { LiveDiffProjection } from './liveProjection'
