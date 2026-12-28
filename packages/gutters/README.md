# @singapore-editor/gutters

Line numbers and fold controls for the Singapore editor.

Part of [Singapore](https://singapore.shaulavo.dev/). A code editor for the browser that keeps every version.

## Install

```sh
npm install @singapore-editor/core @singapore-editor/gutters
```

## Usage

```ts
import { Editor } from '@singapore-editor/dom'
import { createFoldGutterPlugin, createLineGutterPlugin } from '@singapore-editor/gutters'

const host = document.createElement('div')
host.style.height = '400px'
document.body.append(host)

const editor = new Editor(host, {
  plugins: [createLineGutterPlugin(), createFoldGutterPlugin()],
})
editor.setText('const value = 1\n')
```

## API highlights

- `createLineGutterPlugin()` adds line numbers.
- `createFoldGutterPlugin()` adds fold controls.
- The checkout also exports `lineNumbers()` and `folding()`. Use these in composable lists to share a gutter across owners.
- `folding()` enables syntax, manual and indentation folds. Use `folding({ gutter: false })` for commands without the gutter. Removing the last folding plugin shows all rows and preserves the view's saved collapses.

[Generated API reference](https://singapore.shaulavo.dev/docs/reference/api/gutters/overview/)

## Scroll gutters with the text

Gutters stay at the viewport's left edge by default. Set the editor's `gutterScroll` option to
`'content'` to move line numbers, fold arrows and other gutter lanes with horizontal text scrolling.
This is useful for code blocks in documentation and other reading views.

Pass `gutterScroll: 'content'` alongside the editor's `plugins` option. Call
`editor.update({ gutterScroll: 'fixed' })` to switch an open editor back to fixed gutters.

The option applies to every gutter lane, including `gutterLeadingInset`. Vertical scrolling keeps
lanes aligned with their rows. Word wrap keeps its usual text width and continuation-row labels.
Use `'fixed'` to keep gutters at the left edge.

## In the Singapore family

`@singapore-editor/core` owns the editor view. Add these plugins for line numbers and fold controls.

[Singapore README](https://github.com/ShaulLavo/singapore/blob/main/README.md) · [Documentation](https://singapore.shaulavo.dev/docs/start-here/introduction/)

## License

MIT. [License](https://github.com/ShaulLavo/singapore/blob/main/LICENSE)
