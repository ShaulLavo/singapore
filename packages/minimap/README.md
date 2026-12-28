# @singapore-editor/minimap

A worker-rendered file overview with scroll controls for the Singapore editor.

Part of [Singapore](https://singapore.shaulavo.dev/). A code editor for the browser that keeps every version.

## Install

```sh
npm install @singapore-editor/dom @singapore-editor/minimap
```

## Usage

```ts
import { Editor } from '@singapore-editor/dom'
import { createMinimapPlugin } from '@singapore-editor/minimap'

const host = document.createElement('div')
host.style.height = '400px'
document.body.append(host)

const editor = new Editor(host, {
  plugins: [createMinimapPlugin({ side: 'right', showSlider: 'always' })],
})
editor.setText('const value = 1\n')
```

## API highlights

- `createMinimapPlugin()` adds the overview.
- In the checkout, `minimap()` creates a reusable request for a plugin list. Each editor gets its own overview.
- `side` chooses its edge. Updating a `minimap()` request from right to left keeps the same canvas, worker and markers.
- `showSlider` controls the viewport marker.

[Generated API reference](https://singapore.shaulavo.dev/docs/reference/api/minimap/overview/)

## In the Singapore family

`@singapore-editor/dom` owns the editor view. Add this plugin for a file overview beside the text.
Use a bundler that serves the package worker and data assets. See the [hosting guide](https://singapore.shaulavo.dev/docs/guides/bundling/).

[Singapore README](https://github.com/ShaulLavo/singapore/blob/main/README.md) · [Documentation](https://singapore.shaulavo.dev/docs/start-here/introduction/)

## License

MIT. [License](https://github.com/ShaulLavo/singapore/blob/main/LICENSE)
