# @singapore-editor/singapore

Singapore's browser editor and its React and Solid bindings.

## Install

```sh
bun add @singapore-editor/singapore
```

## Use

Give the host a height and mount the view in the browser. The entry imports its own CSS.

```ts
import { Editor } from '@singapore-editor/singapore'

const host = document.getElementById('editor')!
const editor = new Editor(host, { defaultText: '', wordWrap: true })
```

Keep `defaultText: ''` for an empty editor on npm version 0.0.7. In this checkout, `new Editor(host)` accepts typing, paste and composition immediately. Open different text with `editor.setText('hello')`. Call `editor.dispose()` when removing the view.

## Live settings and plugins in the checkout

These examples use the [workspace build](../../docs/development.md#set-up). Version 0.0.7 on npm predates `update`, `add` and the `lineNumbers` export.

### Use a preset or add a plugin

A preset returns settings and a regular `plugins` array. Pass it directly to the constructor.

```ts
import { Editor } from '@singapore-editor/singapore'
import { markdownEditor } from '@singapore-editor/singapore/markdown'

const host = document.getElementById('editor')!
const editor = new Editor(host, markdownEditor({ mode: 'reveal' }))
editor.setText('# Notes')
```

To extend the [code preset](src/code.ts), keep its settings and include its array in yours. You can also spread the array. The TypeScript grammar comes from `@singapore-editor/tree-sitter-languages`.

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const code = codeEditor()
const editor = new Editor(document.getElementById('editor')!, {
  ...code,
  wordWrap: true,
  plugins: [code.plugins, typescript()],
})
editor.setText('const answer: number = 42')
```

To combine presets, spread their settings and explicitly group their plugin arrays. Set your own preferences after the spreads. To leave a feature out, copy the preset's imports and list, then delete the feature you don't need.

### TypeScript with diagnostics and a minimap

Install `@singapore-editor/tree-sitter-languages`, `@singapore-editor/typescript-lsp` and `@singapore-editor/minimap` from the same checkout. The grammar supplies colors. The language service reports the deliberate type error on `"42"`. Remove the quotes to clear it.

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'
import { typescriptLsp } from '@singapore-editor/typescript-lsp'
import { minimap } from '@singapore-editor/minimap'

const code = codeEditor()
const editor = new Editor(document.getElementById('editor')!, {
  ...code,
  defaultText: 'const answer: number = "42"',
  theme: { type: 'dark' },
  plugins: [code.plugins, typescript(), minimap(), typescriptLsp({ uri: 'file:///src/main.ts' })],
})
```

### Start with a plugin array

`basicSetup` is a regular array containing `lineNumbers()`, `folding()` and `multiCursor()`. Install it directly with `new Editor(host, { plugins: basicSetup })` or include it in your list. To omit a feature, copy the list and leave it out.

```ts
import { Editor, basicSetup } from '@singapore-editor/singapore'
import { find } from '@singapore-editor/find'

const editor = new Editor(document.getElementById('editor')!, {
  plugins: [basicSetup, find()],
})
editor.setText('one two one')
editor.get(find)?.open()
```

Use the same import for installation and lookup. `find()` describes the plugin.
`editor.get(find)` returns the [search controls](../find/README.md#api-highlights)
for this view or `null` while the plugin is absent.

`multiCursor()` adds Alt-click, column selection and commands for adding carets and selecting occurrences. An application can set ranges directly with `editor.setSelections([{ anchor: 0 }, { anchor: 4 }])`. Removing the plugin leaves existing ranges in place.

### Add folding on demand

```ts
import { Editor, folding, lineNumbers } from '@singapore-editor/singapore'

const editor = new Editor(document.getElementById('editor')!, {
  wordWrap: true,
  plugins: [lineNumbers()],
})
editor.setText('head\n  body\ntail')
const folds = editor.add(folding())
editor.fold(0)
folds.dispose()
```

The last call shows the folded rows and leaves the line numbers in place. The folding controller and indentation index stay out of an editor that imports only `Editor` and `lineNumbers`. Use `folding({ gutter: false })` for keyboard commands without fold controls.

### Update a setting

```ts
import { Editor, lineNumbers } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const host = document.getElementById('editor')!
const notes = { wordWrap: true, plugins: [lineNumbers()] }
const editor = new Editor(host, {
  ...notes,
  plugins: [notes.plugins, typescript()],
  defaultText: 'const answer = 42',
})

const slider = document.querySelector<HTMLInputElement>('#font-size')!
slider.oninput = () => editor.update({ fontSize: slider.valueAsNumber })
```

Omitted settings keep their values. Use `editor.update({ fontSize: undefined })` to restore the stylesheet size. A supplied `plugins` list replaces the previous list. Nested arrays and conditional entries such as `showNumbers && lineNumbers()` work in either list. Import each grammar from its own subpath.

Use `editor.inspect('fontSize')` to compare the requested size with the size the browser computes. It also tells you whether the constructor, a later update or the stylesheet supplied it. For `wordWrap` and `readOnly`, inspection shows the preference, effective value and number of active plugin holds.

A toolbar can own a separate group and release it without changing the application's list.

```ts
import { find } from '@singapore-editor/find'
import type { Editor } from '@singapore-editor/singapore'

export function bindFind(editor: Editor, toggle: HTMLInputElement) {
  const tools = editor.add(toggle.checked && find())
  toggle.onchange = () => tools.replace(toggle.checked && find())
  return () => {
    toggle.onchange = null
    tools.dispose()
  }
}
```

### Display inline replacements

For a draft using `[done]` as a marker, show a check mark while preserving the text that gets saved.

```ts
import { Editor, inlineReplacements } from '@singapore-editor/singapore'

const status = inlineReplacements(
  ({ textSnapshot }) => {
    if (textSnapshot.length < 6 || textSnapshot.readRange(0, 6) !== '[done]') return []
    return [{ id: 'status', startIndex: 0, endIndex: 6, text: '✓', reveal: 'never' }]
  },
  { trigger: 'edit' },
)

const editor = new Editor(document.getElementById('editor')!, {
  defaultText: '[done] Write a test',
  plugins: [status],
})
```

Use the default syntax trigger for replacements derived from parser captures. Inside `definePlugin`, `scope.inlineReplacements(provider, options)` ties the provider to the view. Call the returned registration's `invalidate()` when an outside value changes. Removing a plugin releases only its own ranges.

### Choose a text operation

| Goal                     | Call                                          | Effect                                                                            |
| ------------------------ | --------------------------------------------- | --------------------------------------------------------------------------------- |
| Type at each selection   | `editor.insertText('hello')`                  | Replaces selected text in one undo step.                                          |
| Edit one range           | `editor.edit({ from: 0, to: 2, text: 'hi' })` | Offsets count UTF-16 code units. The end is exclusive. Pass an array for a batch. |
| Replace a draft          | `editor.replaceText(next)`                    | Keeps the same buffer. Other views see the edit and undo.                         |
| Apply a controlled value | `editor.syncText(next)`                       | Updates the current buffer without adding undo history.                           |
| Open different text      | `editor.setText(next)`                        | Starts a new document with fresh history. Other views keep their buffer.          |

Use `editor.undo()` and `editor.redo()` for history buttons. Each edit method returns `false` when the view rejects a write. `editor.getText()` copies the entire document, so reserve it for operations like saving. Keep a [text snapshot](../core/README.md) for bounded reads. React and Solid controllers share `getText()` and the same `commands.insertText`, `commands.replaceText`, `commands.edit`, `commands.undo` and `commands.redo` methods.

### Listen for changes

For small drafts, `onTextChange` copies the whole text once per local edit batch, including undo and redo. Loading, syncing, moving the caret or editing a shared buffer from another view leaves this callback quiet. `onStateChange` follows view state, including the selection and syntax, without requesting a full string. Use `onDidTransaction` if you need each logical edit before batching.

```ts
import { Editor } from '@singapore-editor/singapore'

const status = document.getElementById('status')!
const editor = new Editor(document.getElementById('editor')!, {
  onTextChange: (text) => localStorage.setItem('draft', text),
  onStateChange: (state) => {
    status.textContent = String(state.length)
  },
})
editor.setText(localStorage.getItem('draft') ?? '')
```

In JSX, `onChange(text)` remains the controlled value callback. The browser constructor's previous `onChange(state, change)` spelling is deprecated in favor of `onStateChange`.

### Diagnose a setup

`editor.inspect().diagnostics` lists current setup problems. Use `onDiagnostic` for a callback as they appear. With no callback, a development build that sets `import.meta.env.DEV` warns once while a problem persists.

| Code                        | What to check                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `MISSING_LANGUAGE_PROVIDER` | Add the requested language plugin, or call `editor.setLanguage(null)` to select plain text.                         |
| `ZERO_HOST_HEIGHT`          | Give the visible container a CSS height or choose `height: 'content'`.                                              |
| `READ_ONLY_EDIT`            | A write through the API was blocked. `editor.inspect('readOnly')` distinguishes your preference from a plugin hold. |
| `PLUGIN_CONFLICT`           | Check `issue.owners` for competing plugin requests and keep one set of options.                                     |
| `PLUGIN_FAILED`             | Check `issue.plugin` and `issue.phase`. Change its options or remove and add the plugin again to retry.             |
| `SHORTCUT_CONFLICT`         | Bind one of the competing commands explicitly or change its default shortcut.                                       |

`setLanguage` applies to the current document. Before the first load, it sets the default. `undefined` restores inference when no explicit default is set.

### Other integrations

Use `markdownEditor({ mode: 'visual' })` from `@singapore-editor/singapore/markdown`
to edit formatted text with markers hidden. The default, `reveal`, shows markup near the
selection. Choose `source` for raw Markdown or `preview` for a read-only article.
See the [Markdown guide](../markdown/README.md).

Install `@singapore-editor/tree-sitter-languages` for the TypeScript example and `@singapore-editor/find` for the toolbar. The checkout exposes a single browser editor. The [migration guide](../../docs/base-editor.md#migrating-the-experimental-base-entry) covers the experimental subpaths.

### Migrate from kits

Replace `{ kit: codeEditor() }` with `codeEditor()`. Put optional grammars, language services and the minimap in `plugins`. The React and Solid components accept the same properties with `<Editor {...codeEditor()} />`.

Replace `setPlugins(list)` with `update({ plugins: list })` and `addPlugin(plugin)` with `add(plugin)`. Keep the returned handle to replace or dispose that group independently. To reset a setting in a patch, pass `undefined`. The [migration table](../../docs/base-editor.md#update-a-mounted-editor) covers removal and complete list updates.

The composer delivers `onSubmit(text, context)`. Read the submit intent from `context.intent`. A snapshot diff accepts `diff({ original, modified })` and the explicit `source` form. Add `diffPlugin({ source: { kind: 'live', original } })` to a plugin list for a live comparison.

## Write a plugin in the checkout

Define the factory once. Each editor owns its subscriptions, so the same plugin can serve two views.

```ts
import { definePlugin, textInput } from '@singapore-editor/singapore'

export const characterCount = definePlugin<{ target: HTMLElement }>({
  name: 'notes.character-count',
  setup(scope, options) {
    const render = () => {
      options.get('target').textContent = String(scope.read(textInput).length)
    }
    scope.watch(textInput, render)
    options.watch('target', render)
  },
})
```

Pass `characterCount({ target: counter })` in `plugins`. Passing a new target on the next update redirects the count without running setup again. Use `restartOn` for fields that need a fresh setup. The count uses UTF-16 code units.

To let a toolbar call your plugin, export a typed token alongside the factory.

```ts
import { createEditorCapabilityToken, definePlugin } from '@singapore-editor/singapore'

export const stamp = createEditorCapabilityToken<{ insert(): boolean }>('notes.stamp')
export const timestamp = definePlugin({
  name: stamp.id,
  setup(scope) {
    const insert = () => scope.insertText(new Date().toISOString())
    scope.provideCapability(stamp, { insert })
    scope.command({
      id: 'notes.stamp.insert',
      title: 'Insert timestamp',
      shortcut: 'Mod+Shift+I',
      run: insert,
    })
  },
})
```

Install `timestamp()` and call `editor.get(stamp)?.insert()` from the toolbar.
The same action runs through `editor.dispatchCommand('notes.stamp.insert')` or
the shortcut. Omit `provideCapability` if a command is enough. The insert
replaces each selection in one undo step. It returns `false` during
composition, in a read-only editor, when a text gate refuses input or after removal.

Prefix each command ID with the plugin name and a dot. Set `mutates: false` for a command that should run in a read-only view. A handler can return `false` to let the next binding try. A hosted editor registers the command with the app and leaves the app's keymap intact.

If two plugins claim the same shortcut, `editor.inspect().diagnostics` lists both command IDs under `SHORTCUT_CONFLICT`. Neither shortcut runs until the conflict clears. You can still run either command or bind one explicitly through `editor.update({ keymap: { bindings: [{ keys: 'Mod+Shift+I', command: 'notes.stamp.insert' }] } })`.

Independent requests for `lineNumbers()` share one gutter. A bare request accepts another owner's explicit options. If two owners request different widths, the editor disables the disputed gutter and reports `PLUGIN_CONFLICT` through `onDiagnostic`. Inspect the owners with `editor.inspect().diagnostics`. Removing the conflicting request restores the remaining one.

A failed `setup` or options watcher releases that plugin's commands, capabilities and subscriptions. Other plugins stay active. To protect source text even if rendering fails, declare `requiresReadOnly: true` on the definition. For a plugin with an optional preview, use `requiresReadOnly: options => options.mode === 'preview'`. The hold begins before setup and lasts while the preview is requested.
