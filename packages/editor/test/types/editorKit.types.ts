import {
  Editor,
  defineEditorFeature,
  type EditorKit,
  type EditorPlugin,
} from '@singapore-editor/dom'

declare const host: HTMLElement
declare const plugin: EditorPlugin

const gutter = defineEditorFeature({
  name: 'gutter',
  options: { width: 42 },
  equals: (a, b) => a.width === b.width,
  create: ({ width }) => ({ name: 'gutter', activate: () => void width.toFixed() }),
})

const diff = defineEditorFeature({
  name: 'diff',
  options: 'unified',
  create: (mode: 'unified' | 'split') => ({
    name: 'diff',
    activate: () => void mode.toUpperCase(),
  }),
  reconfigure: (active, next, previous) => active.name === 'diff' && next === previous,
})

const kit = {
  name: 'code',
  defaults: { languageId: 'typescript' },
  features: [gutter, diff],
} satisfies EditorKit
const editor = new Editor(host, { kit, plugins: [plugin] })
editor.reconfigure({ kit, features: [diff, gutter] })

defineEditorFeature({
  name: 'bad',
  // @ts-expect-error The factory's options must agree with the descriptor's options.
  options: { width: 42 },
  create: (options: { width: string }) => ({ name: options.width, activate: () => undefined }),
})
