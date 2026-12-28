# Write a plugin

Use a plugin when behavior belongs to a view and should stop when you remove it. Configure the editor's own settings, such as font size or wrapping, directly on the editor.

## Write a reusable plugin in the checkout

The following example requires the unreleased workspace packages. Define the factory once and call it with the options for each view. This example displays a UTF-16 length without copying the document into a string.

```ts
import { Editor, definePlugin, textInput } from '@singapore-editor/singapore'

const characterCount = definePlugin<{ target: HTMLElement }>({
  name: 'notes.character-count',
  setup(scope, options) {
    const render = () => {
      options.get('target').textContent = String(scope.read(textInput).length)
    }
    scope.watch(textInput, render)
    options.watch('target', render)
  },
})

const host = document.querySelector<HTMLElement>('#editor')!
const target = document.createElement('output')
host.after(target)
const editor = new Editor(host, { plugins: [characterCount({ target })] })
editor.setText('Write here')
```

`scope.watch` runs immediately and on changes. The editor releases both subscriptions on removal. Return a cleanup function from `setup` for resources you create yourself.

To change the target, keep the same factory and pass a new request in `editor.update({ plugins: [characterCount({ target: next })] })`. That call replaces the declared list. To manage a plugin independently, use `const tools = editor.add(plugin)`, then `tools.replace(next)` or `tools.dispose()`. A plugin with conflicting options appears in `editor.inspect().diagnostics` with the owners of each request.

## Low-level plugin activation

A plain `EditorPlugin` exposes the underlying activation and disposal contract.

### Define a plugin

```ts
import { Editor } from '@singapore-editor/dom'
import type { EditorPlugin } from '@singapore-editor/dom'

const lifecyclePlugin: EditorPlugin = {
  name: 'example.lifecycle',
  activate() {
    console.log('Editor feature active')
    return { dispose: () => console.log('Editor feature released') }
  },
}
const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, {
  plugins: [lifecyclePlugin],
})
```

### Own the cleanup

The disposable returned by activation releases the feature's work when that activation ends. A plugin that starts a worker, subscribes to host state or mounts DOM must release those resources through its lifecycle. Disposing the editor releases its owned plugin activations.

### Add only the contributions you need

The `/extensions` entry point exposes view contributions, capability tokens and decoration APIs. The experimental `createPlugin` authoring API uses named inputs and view scopes to describe the data a feature reads. Its public API can still change. Consult the generated reference before adopting it.

Plugins can work on an editor given plain text. Add a document id or external session when a feature needs shared identity, and support plain options when it only needs a URI or language.

## Scroll gutters in a reading view

Line numbers and fold markers stay at the left edge by default. For a documentation code block,
set `gutterScroll: 'content'` on the editor. All gutter lanes then move horizontally with the text,
including any leading inset.

```ts
import { Editor } from '@singapore-editor/dom'
import { createFoldGutterPlugin, createLineGutterPlugin } from '@singapore-editor/gutters'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, {
  gutterScroll: 'content',
  plugins: [createLineGutterPlugin(), createFoldGutterPlugin()],
})
editor.setText('A line of text to read')
```

Gutters stay aligned with virtualized rows during vertical scrolling. Word wrap keeps its usual
text width and continuation-row labels. Set `gutterScroll: 'fixed'`, or call
`editor.update({ gutterScroll: 'fixed' })`, to keep gutters at the viewport edge.

## If it doesn't work

### A feature still runs after closing the editor

Put each listener and worker under an owned disposable. Check externally supplied services separately from the editor's resources.

### The plugin works only for named documents

Check whether the feature actually needs shared identity. A URI or language can be a plain integration option for an unnamed editor.

Continue with the [packages reference](/docs/reference/packages/) and [workers](../concepts/workers.md).
