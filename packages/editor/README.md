# @singapore-editor/dom

Singapore's browser editor and view plugin API.

## Install

```sh
bun add @singapore-editor/dom
```

## Usage

```ts
import { Editor } from '@singapore-editor/dom'

const host = document.querySelector<HTMLElement>('#editor')!
const editor = new Editor(host, { defaultText: 'const value = 1', wordWrap: true })
```

Give the host a height or use the editor's content-height mode. A bundler
that handles CSS imports loads the editor stylesheet with the package.
Call `editor.dispose()` when removing the view.

In the checkout, install `createFoldingPlugin()` from this package for folding
commands, or use `folding()` from `@singapore-editor/singapore` for commands
and gutter controls. The `folding` setting only affects an installed plugin.

The [workspace examples](../singapore/README.md#live-settings-and-plugins-in-the-checkout) show live settings and plugin groups. Both package roots use this constructor and plugin contract. See the [migration guide](../../docs/base-editor.md#migrating-the-experimental-base-entry) if you used the experimental entry.

Touch selection opens an action menu by default. Set `touchSelection: false`
to hide the menu while keeping touch selection and typing. Customize the
menu with `--editor-touch-menu-background`, `--editor-touch-menu-foreground`,
and `--editor-touch-menu-action-background` on the editor host.
Use `touchSelection: { haptics: true }` to enable device feedback, or
provide an `items` callback to add actions for the selected text.

[Browser layout](../../docs/display/browser-virtualization.md) · [Extension hooks](../../docs/architecture/extension-hooks.md) · [Portable core](../core/README.md)
