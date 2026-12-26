# @singapore-editor/singapore

One browser entry for Singapore's editor, persona kits, and React and Solid components.

## Install

```sh
bun add @singapore-editor/singapore
```

## Use

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'

export function mount(host: HTMLElement) {
  const editor = new Editor(host, { kit: codeEditor() })
  editor.setText('const greeting = "Hello, Singapore"\n')
  return editor
}
```

Use `markdownEditor({ mode: 'preview' })` from `@singapore-editor/singapore/markdown`
for a read-only document and `reveal` for editing. See the [Markdown guide](../markdown/README.md).

The umbrella has `/code`, `/markdown`, `/composer`, `/diff`, `/react`, and `/solid` subpaths. Browser entries load their own CSS. Install a grammar package separately to add code highlighting.
