# @singapore-editor/markdown

Markdown display and editing commands for the [Singapore editor](https://singapore.shaulavo.dev/).

## Install

```sh
bun add @singapore-editor/dom @singapore-editor/markdown
```

## Use

```ts
import { Editor } from '@singapore-editor/dom'
import { createMarkdownPlugin } from '@singapore-editor/markdown'

const markdown = createMarkdownPlugin({ mode: 'reveal', authoring: true })
const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, {
  plugins: [markdown],
})
editor.setText('# Notes\n\nSome **bold** text.', { languageId: 'markdown' })

markdown.configure({ mode: 'source', authoring: true })
```

`source` shows the Markdown as typed. `reveal` formats it and shows markup near the selection.
`visual` keeps formatting applied as the selection moves. All three modes edit the same source.

[Authoring commands](docs/authoring.md) · [API reference](https://singapore.shaulavo.dev/docs/reference/api/markdown/overview/)
