# @singapore-editor/diff

Compare full files or parse Git patches, then project the changes into stacked or split rows.

## Install

```sh
npm install @singapore-editor/diff
```

## Usage

```ts
import { createStackedProjection, createTextDiff, joinRenderLines } from '@singapore-editor/diff'

const file = createTextDiff({
  oldFile: { path: 'note.ts', text: 'const value = 1\n' },
  newFile: { path: 'note.ts', text: 'const value = 2\n' },
})
console.log(joinRenderLines(createStackedProjection(file).rows))
```

The package root works in Node, Bun, and workers. Use `createDiffProjectionController(file, regions)` to follow a shared expansion store. Dispose the controller when you finish reading the projections.

For a browser editor, import `createDiffPlugin` and `createDiffEditorOptions` from `@singapore-editor/diff/editor`. The browser entry loads the diff styles through your bundler. Use a client-only import or CSS-aware bundling in an SSR app.

[Host a diff editor](docs/hosting.md) · [API reference](https://singapore.shaulavo.dev/docs/reference/api/diff/overview/)
