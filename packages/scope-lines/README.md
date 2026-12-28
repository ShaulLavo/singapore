# @singapore-editor/scope-lines

Indent guides, sticky headers, and bracket pair colors for the Singapore editor.

Part of [Singapore](https://singapore.shaulavo.dev/). A code editor for the browser that keeps every version.

## Install

```sh
npm install @singapore-editor/core @singapore-editor/dom @singapore-editor/scope-lines
```

## Usage

```ts
import { Editor } from '@singapore-editor/dom'
import {
  createBracketColorsPlugin,
  createScopeLinesPlugin,
  createStickyScrollPlugin,
} from '@singapore-editor/scope-lines'

const host = document.createElement('div')
host.style.height = '400px'
document.body.append(host)

const editor = new Editor(host, {
  plugins: [createScopeLinesPlugin(), createStickyScrollPlugin(), createBracketColorsPlugin()],
})
editor.setText('function run() {\n' + '  step()\n'.repeat(60) + '}')
```

## API highlights

- `createScopeLinesPlugin()` draws indent guides.
- `createStickyScrollPlugin()` keeps enclosing headers visible.
- `createBracketColorsPlugin()` colors bracket nesting.

[Generated API reference](https://singapore.shaulavo.dev/docs/reference/api/scope-lines/overview/)

## In the Singapore family

`@singapore-editor/dom` owns the browser view. Bracket pair colors need a syntax plugin.
Indent guides and sticky headers can use indentation alone. In the [workspace build](../../docs/development.md#set-up),
the two readers share ranges without enabling fold commands or displaying a gutter.
Add `folding()` from `@singapore-editor/gutters` if you also want fold controls.

[Singapore README](https://github.com/ShaulLavo/singapore/blob/main/README.md) · [Documentation](https://singapore.shaulavo.dev/docs/start-here/introduction/)

## License

MIT. [License](https://github.com/ShaulLavo/singapore/blob/main/LICENSE)
