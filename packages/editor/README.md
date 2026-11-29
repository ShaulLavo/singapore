# @singapore-editor/dom

Singapore's browser editor and view plugin API.

## Install

This private workspace package is available in the Singapore checkout.
Run `bun install --frozen-lockfile` and `bun run build` at the repository root.

## Usage

```ts
import { Editor } from '@singapore-editor/dom'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!)
editor.setText('const value = 1\n')
```

Give the host a height or use the editor's content-height mode. A bundler
that handles CSS imports loads the editor stylesheet with the package.
Call `editor.dispose()` when removing the view.

[Browser layout](../../docs/display/browser-virtualization.md) · [Extension hooks](../../docs/architecture/extension-hooks.md) · [Portable core](../core/README.md)
