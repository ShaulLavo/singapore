# @singapore-editor/dom

Singapore's browser editor and view plugin API.

## Install

Not on npm yet. Build it from a Singapore checkout with
`bun install --frozen-lockfile` and `bun run build` at the repository root.

## Usage

```ts
import { Editor } from '@singapore-editor/dom'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!)
editor.setText('const value = 1\n')
```

Give the host a height or use the editor's content-height mode. A bundler
that handles CSS imports loads the editor stylesheet with the package.
Call `editor.dispose()` when removing the view.

Touch selection opens an action menu by default. Set `touchSelection: false`
to hide the menu while keeping touch selection and typing. Customize the
menu with `--editor-touch-menu-background`, `--editor-touch-menu-foreground`,
and `--editor-touch-menu-action-background` on the editor host.
Use `touchSelection: { haptics: true }` to enable device feedback, or
provide an `items` callback to add actions for the selected text.

[Browser layout](../../docs/display/browser-virtualization.md) · [Extension hooks](../../docs/architecture/extension-hooks.md) · [Portable core](../core/README.md)
