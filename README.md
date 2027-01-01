# Singapore

Singapore is a code editor for the browser. You can add syntax highlighting, search or a minimap to an open editor without losing the selection or undo history.

It also has a [Markdown editor](packages/markdown/README.md), [diff views](packages/diff/README.md), [live collaboration](packages/collaboration/README.md) and components for React and Solid.

[Live demo](https://singapore.shaulavo.dev/demo/) · [Quick start](https://singapore.shaulavo.dev/docs/start-here/quick-start/) · [Plugin examples](packages/singapore/README.md)

## Start with plain text

```sh
npm install @singapore-editor/singapore
```

Give the editor a container with a height, such as `<div id="editor" style="height: 20rem"></div>`. Run this in the browser with a bundler that handles CSS imports.

```ts
import { Editor } from '@singapore-editor/singapore'

const host = document.getElementById('editor')!
const editor = new Editor(host, { defaultText: 'Hello, Singapore' })
```

For an empty editor, use `new Editor(host)`. Use `editor.getText()` to read the text when saving. Call `editor.dispose()` when you remove the view.

## Add line numbers and TypeScript

```sh
npm install @singapore-editor/tree-sitter-languages
```

Replace the first example with this one. With a single grammar, the editor can highlight text without a filename.

```ts
import { Editor, lineNumbers } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const host = document.getElementById('editor')!
const editor = new Editor(host, {
  defaultText: 'const answer: number = 42',
  plugins: [lineNumbers(), typescript()],
})
```

[Documentation](https://singapore.shaulavo.dev/) · [Benchmark reports](docs/performance/README.md) · [Development](docs/development.md) · [License](LICENSE)
