import { defineEditorFeature, type EditorFeature, type EditorKit } from '@singapore-editor/dom'
import {
  DIFF_PLUGIN_NAME,
  createDiffEditorOptions,
  createDiffPlugin,
  updateDiffPlugin,
  type DiffOptions,
  type DiffSnapshotOptions,
} from '@singapore-editor/diff/editor'

export type { DiffOptions, DiffSnapshotOptions, DiffSource } from '@singapore-editor/diff/editor'

export function diffFeature(options: DiffOptions): EditorFeature {
  return defineEditorFeature({
    name: DIFF_PLUGIN_NAME,
    options,
    create: createDiffPlugin,
    reconfigure: updateDiffPlugin,
  })
}

export function diff(options: DiffSnapshotOptions): EditorKit {
  return {
    name: 'diff',
    defaults: createDiffEditorOptions(),
    features: [diffFeature(options)],
  }
}
