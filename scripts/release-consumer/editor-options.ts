import type { Editor as DomEditor } from '@singapore-editor/dom'
import { find } from '@singapore-editor/find'
import { minimap } from '@singapore-editor/minimap'
import { typescriptLsp } from '@singapore-editor/typescript-lsp'
import {
  Editor,
  basicSetup,
  createEditorCapabilityToken,
  definePlugin,
  folding,
  inlineReplacements,
  lineNumbers,
  multiCursor,
  textInput,
  type EditorOptions,
  type EditorPatch,
  type PluginInput,
} from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
import { composer } from '@singapore-editor/singapore/composer'
import { diff } from '@singapore-editor/singapore/diff'
import { markdownEditor } from '@singapore-editor/singapore/markdown'
import { readMarkdownPresentation } from '@singapore-editor/tree-sitter'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const count = createEditorCapabilityToken<{ length(): number }>('example.length')
const counter = definePlugin<{ target: HTMLElement }>({
  name: 'example.length',
  setup(scope, options) {
    scope.provideCapability(count, { length: () => scope.read(textInput).length })
    scope.command({
      id: 'example.length.insert',
      title: 'Insert character count',
      shortcut: 'Mod+Shift+I',
      run: () => scope.insertText(String(scope.read(textInput).length)),
    })
    const render = () => {
      options.get('target').textContent = String(scope.read(textInput).length)
    }
    scope.watch(textInput, render)
    options.watch('target', render)
  },
})

/** Exercise the published declaration files with exactOptionalPropertyTypes enabled. */
export function mount(host: HTMLElement, target: HTMLElement, numbers: boolean) {
  const code = codeEditor()
  code.wordWrap = true
  const optional: readonly PluginInput[] = [numbers && lineNumbers(), null, undefined]
  const options = {
    ...code,
    defaultText: 'let value = 42',
    onTextChange: (text) => {
      target.textContent = text
    },
    onStateChange: (state) => {
      target.title = String(state.length)
    },
    plugins: [code.plugins, optional, typescript(), counter({ target })],
  } satisfies EditorOptions
  const editor: DomEditor = new Editor(host, options)
  const length: number | undefined = editor.get(count)?.length()
  if (length === 0) editor.dispatchCommand('example.length.insert')
  if (length) editor.get(find)?.open()
  editor.get(find)?.close()
  editor.setSelections([{ anchor: 0 }, { anchor: 4 }])
  editor.focus()
  const labels = editor.add(inlineReplacements(() => [], { trigger: 'edit' }))
  labels.dispose()
  const extra = editor.add([basicSetup, multiCursor()])
  extra.dispose()
  const inserted: boolean = editor.insertText('!')
  const replaced: boolean = editor.replaceText('let value = 42')
  const applied: boolean = editor.edit({ from: 0, to: 3, text: 'const' })
  if (inserted && replaced && applied) editor.undo()
  for (const issue of editor.inspect().diagnostics) {
    if (issue.code === 'MISSING_LANGUAGE_PROVIDER') target.title = issue.languageId
    if (issue.code === 'PLUGIN_CONFLICT') target.title = issue.owners.join(', ')
  }
  const tools = editor.add([find(), minimap(), typescriptLsp({ uri: 'file:///src/main.ts' })])
  tools.replace([lineNumbers(), folding({ gutter: false }), find()])
  const patch: EditorPatch = { maxHeight: undefined, fontSize: 16 }
  editor.update(patch)
  editor.setLanguage(undefined)
  editor.undo()
  editor.redo()
  const text: string = editor.getText()
  tools.dispose()
  editor.update(markdownEditor({ mode: 'reveal' }))
  editor.update(composer({ onSubmit: (draft, context) => context.editor.setText(draft) }))
  editor.update(diff({ original: text, modified: 'next' }))
  editor.update({
    ...diff({
      original: text,
      modified: 'next',
      mode: 'split',
      splitLayout: { paneOptions: { original: { ariaLabel: 'Before' } } },
    }),
    fontSize: 16,
  })
  editor.dispose()
}

/** A missing grammar declaration would silently turn both types into any under skipLibCheck. */
export async function checkMarkdownTypes(records: Uint32Array) {
  // @ts-expect-error The parser accepts open or ended input.
  await readMarkdownPresentation(records, 'unknown')
  const article = await readMarkdownPresentation(records, 'ended')
  if (!article) return
  // @ts-expect-error The root has a typed children array.
  const invalid: string = article.root.children
  return invalid
}

export function invalidSetups(host: HTMLElement, editor: Editor) {
  // @ts-expect-error A live patch goes through update.
  editor.reconfigure({ fontSize: 16 })
  // @ts-expect-error Replace the list with update({ plugins }).
  editor.setPlugins([])
  // @ts-expect-error Use the handle returned by add.
  editor.addPlugin(find())
  // @ts-expect-error Each owner releases its own handle.
  editor.removePlugin(find())
  // @ts-expect-error Find controls belong to the plugin.
  editor.openFind()
  // @ts-expect-error The factory identifies the controls, not an installation request.
  editor.get(find())
  // @ts-expect-error The control returned by get is typed.
  editor.get(find)?.typo()
  // @ts-expect-error A contributed command id includes its plugin namespace.
  editor.dispatchCommand('insertCount')
  // @ts-expect-error Use editor.get(token) for all capabilities.
  editor.getFeature(find)
  // @ts-expect-error Typography belongs to update({ fontSize }).
  editor.setFontSize(16)
  // @ts-expect-error Wrapping belongs to update({ wordWrap }).
  editor.setWordWrap(true)
  // @ts-expect-error Use update({ height, maxHeight }) to adjust sizing.
  editor.setHeight('content')
  // @ts-expect-error A plugin contributes inline replacements.
  editor.setInlineMap(null)
  // @ts-expect-error The plugin registration owns the provider.
  editor.setInlineReplacementProvider(null)
  // @ts-expect-error The preset itself supplies the options.
  new Editor(host, { kit: codeEditor() })
  // @ts-expect-error Only the list can be nested into another plugin list.
  new Editor(host, { plugins: [codeEditor()] })
  const initial = { defaultText: 'content', wordWrap: false }
  // @ts-expect-error A slider update cannot reopen the original document.
  editor.update(initial)
  const oldLayout = { paneOptions: { original: { fontSize: 14 }, modified: { fontSize: 12 } } }
  // @ts-expect-error The modified pane always takes its font from the host.
  diff({ original: 'old', modified: 'new', splitLayout: oldLayout })
}
