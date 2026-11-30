# @singapore-editor/plugin-ui

Shared hover tooltips and anchored popups for Singapore editor plugins.

Part of [Singapore](https://singapore.shaulavo.dev/). A code editor for the browser that keeps every version.

## Install

Run these commands from a Singapore checkout.

```sh
bun install --frozen-lockfile
bun run build
```

## Usage

Show a standalone tooltip. Editor plugins can also register shared hover participants.

```ts
import { createTooltipController } from '@singapore-editor/plugin-ui/tooltip'

const tooltip = createTooltipController({
  document,
  themeSource: document.body,
  reentryElement: document.body,
})
tooltip.show({
  anchor: new DOMRect(24, 80, 100, 20),
  hoverText: '**Hello** from a plugin',
  theme: null,
})
// Call tooltip.dispose() when removing the popup.
```

## API highlights

- Register a provider for `EDITOR_HOVER_PARTICIPANT` from `@singapore-editor/plugin-ui/hover-participant`. The editor loads hover on the first registration and removes it when the last participant leaves.
- `createTooltipController()` controls a tooltip.
- `createAnchoredSurface()` places a popup beside an anchor.

[Generated API reference](https://singapore.shaulavo.dev/docs/reference/api/plugin-ui/overview/)

## In the Singapore family

`@singapore-editor/dom` owns the editor view. Plugins use this package to share hover content and position popups.

[Singapore README](https://github.com/ShaulLavo/singapore/blob/main/README.md) · [Documentation](https://singapore.shaulavo.dev/docs/start-here/introduction/)

## License

MIT. [License](https://github.com/ShaulLavo/singapore/blob/main/LICENSE)
