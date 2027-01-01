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

## Time to first TypeScript colors

These are median times for the full editors in headless Chromium on December 26, 2026. The clock stops at the first frame that can show syntax colors. Parsing can continue afterward.

| Input   | Singapore | CodeMirror 6 |
| ------- | --------: | -----------: |
| 1 MiB   |  208.0 ms |      86.0 ms |
| 10 MiB  |  207.9 ms |      97.2 ms |
| 50 MiB  |  228.8 ms |     158.0 ms |
| 100 MiB |  251.5 ms |     234.8 ms |
| 200 MiB |  312.1 ms |     438.3 ms |

CodeMirror showed colors sooner in five of eight runs at 100 MiB. Singapore did so in all eight at 200 MiB. CodeMirror used less JavaScript heap at every size. Including the parser and lazy assets, the gzipped files totaled 660.4 KiB for Singapore and 160.3 KiB for CodeMirror. See the [full comparison and raw samples](docs/performance/full-editor-2026-12-26/README.md).

[Documentation](https://singapore.shaulavo.dev/) · [Benchmark reports](docs/performance/README.md) · [Development](docs/development.md) · [License](LICENSE)
