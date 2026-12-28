import { createPluginFactory } from '@singapore-editor/dom/internals'
import {
  DIFF_PLUGIN_NAME,
  createDiffEditorOptions,
  createDiffPlugin,
  updateDiffPlugin,
  type DiffOptions,
  type DiffSnapshotOptions,
  type DiffSource,
} from '@singapore-editor/diff/editor'

export type { DiffOptions, DiffSnapshotOptions, DiffSource } from '@singapore-editor/diff/editor'

export const diffPlugin = createPluginFactory<DiffOptions>({
  name: DIFF_PLUGIN_NAME,
  requiresReadOnly: ({ source }) => source.kind !== 'live',
  create: createDiffPlugin,
  reconfigure: updateDiffPlugin,
})

type StringSnapshot = Omit<Extract<DiffSource, { kind: 'snapshot' }>, 'kind'> &
  Omit<DiffSnapshotOptions, 'source'> & { readonly source?: never }

type ExplicitSnapshot = DiffSnapshotOptions & {
  readonly original?: never
  readonly modified?: never
}

function snapshotOptions(options: StringSnapshot | ExplicitSnapshot): DiffSnapshotOptions {
  if (options.source) return options
  const { original, modified, path, languageId, contextLines, ...settings } = options
  return {
    ...settings,
    source: { kind: 'snapshot', original, modified, path, languageId, contextLines },
  }
}

/** Compare two strings or supply an explicit snapshot or patch source. */
export function diff(options: StringSnapshot | ExplicitSnapshot) {
  const { editability: _editability, ...presentation } = createDiffEditorOptions()
  return { ...presentation, readOnly: true, plugins: [diffPlugin(snapshotOptions(options))] }
}
