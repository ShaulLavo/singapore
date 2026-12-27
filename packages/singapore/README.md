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

Open different text with `editor.setText('hello')`. Call `editor.dispose()` when removing the view.

## Live settings and plugins in the checkout

These examples use the [workspace build](../../docs/development.md#set-up). Version 0.0.7 on npm predates `update`, `add` and the `lineNumbers` export.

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

A toolbar can own a separate group and release it without changing the application's list.

```ts
import { createEditorFindPlugin } from '@singapore-editor/find'
import type { Editor } from '@singapore-editor/singapore'

export function bindFind(editor: Editor, toggle: HTMLInputElement) {
  const find = createEditorFindPlugin()
  const tools = editor.add(toggle.checked && find)
  toggle.onchange = () => tools.replace(toggle.checked && find)
  return () => {
    toggle.onchange = null
    tools.dispose()
  }
}
```

Use `editor.undo()` and `editor.redo()` for history buttons. `editor.getText()` copies the entire document, so reserve it for operations like saving. Keep a [text snapshot](../core/README.md) for bounded reads.

Use `markdownEditor({ mode: 'preview' })` from `@singapore-editor/singapore/markdown`
for a read-only document and `reveal` for editing. See the [Markdown guide](../markdown/README.md).

Install `@singapore-editor/tree-sitter-languages` for the TypeScript example and `@singapore-editor/find` for the toolbar. The separate [experimental base entry](../../docs/base-editor.md) is available in the checkout.
