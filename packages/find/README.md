# @singapore-editor/find

Find and replace with regular expressions and case-preserving replacements for the Singapore editor.

Part of [Singapore](https://singapore.shaulavo.dev/). A code editor for the browser that keeps every version.

## Install

```sh
npm install @singapore-editor/core @singapore-editor/dom @singapore-editor/find
```

## Usage

```ts
import { Editor } from '@singapore-editor/dom'
import { createEditorFindPlugin } from '@singapore-editor/find'

const host = document.createElement('div')
host.style.height = '400px'
document.body.append(host)

const editor = new Editor(host, {
  plugins: [createEditorFindPlugin()],
})
editor.setText('const value = 1\n')
```

## API highlights

The published `createEditorFindPlugin()` adds the search widget. The following
shorter setup uses the [workspace build](../../docs/development.md#set-up).

```ts
import { Editor } from '@singapore-editor/dom'
import { find } from '@singapore-editor/find'

const editor = new Editor(document.getElementById('editor')!, {
  defaultText: 'one two one',
  plugins: [find()],
})
editor.get(find)?.open()
```

Call `find()` when installing the plugin. Pass `find` to `editor.get` for that
view's controls. The result is `null` if the plugin is absent. Look it up when
the user presses a toolbar button so removal and reinstallation work.

- `open()` and `openReplace()` focus the widget. `toggle()` and `close()` change its visibility.
- `next()` and `previous()` move between matches. `selectAllMatches()` selects every match.
- `replaceOne()` and `replaceAll()` apply the current replacement.

[Generated API reference](https://singapore.shaulavo.dev/docs/reference/api/find/overview/)

## In the Singapore family

`@singapore-editor/dom` owns the browser view. Add this plugin for find and replace.

[Singapore README](https://github.com/ShaulLavo/singapore/blob/main/README.md) · [Documentation](https://singapore.shaulavo.dev/docs/start-here/introduction/)

## License

MIT. [License](https://github.com/ShaulLavo/singapore/blob/main/LICENSE)
