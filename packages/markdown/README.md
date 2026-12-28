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

markdown.configure({ mode: 'visual', authoring: true })
```

All four modes use the same Markdown text. Call `configure` with the full options to switch
modes without losing the selection or undo history.

| Mode               | What you see                                             | Editable |
| ------------------ | -------------------------------------------------------- | -------- |
| `source`           | Markdown as typed                                        | Yes      |
| `reveal` (default) | Formatted text with markup near the selection            | Yes      |
| `visual`           | Formatted text with markers hidden even at the selection | Yes      |
| `preview`          | A rendered article with native text selection            | No       |

For example, select the word in `**bold**`. Reveal shows the asterisks. Visual keeps them
hidden while you edit. Both save the same Markdown. MDX keeps the host's source view
and editability.

## Preview

```ts
import { Editor } from '@singapore-editor/dom'
import { createMarkdownPlugin } from '@singapore-editor/markdown'

const preview = createMarkdownPlugin({ mode: 'preview' })
const reader = new Editor(document.querySelector<HTMLElement>('#preview')!, { plugins: [preview] })
reader.setText('# Notes\n\n> A quotation', { languageId: 'markdown' })
```

Select and copy text, follow links, use browser Find or print the complete article.
For a split view, attach independent editor sessions to the same buffer. Only the
Preview view takes a read-only hold. Switching back releases that hold.

- Use `setText` to replace the document, or `syncText` with accumulated text to preserve
  the session. `editor.edit()` and authoring commands cannot write through Preview.
- For streams, give each reply a separate plugin with `previewInput: 'open'`. After the last
  chunk or cancellation, call `configure` with the full options and `previewInput: 'ended'`.
  This is the default for files. Configuration applies to all mounts and survives document swaps.
- `openLink` handles approved links. Local fragments stay within the pane. Raw HTML is text.
  Images show alt text unless `resolveImage(src)` returns an approved HTTPS, same-origin HTTP
  or blob URL. Return `null` to block a request. The host revokes its own blob URLs.
- `highlightCode(value, language, signal)` returns a promise of editor tokens relative to
  the exact block value. Replace the callback on theme changes. Blocks over 16,384 UTF-16
  units and unknown languages stay plain.
- `previewCode(value, language)` can return synchronous tokens while `highlightCode` runs.
  The article uses the editor's syntax palette. A successful answer replaces all preview
  colors, even when it returns no tokens. To show the article before a fence grammar loads,
  let the Markdown plugin parse the preview and call your highlighting service from
  `highlightCode`. A document parser that also parses embedded languages can delay the
  entire article until those grammars load.
- Above 131,072 UTF-16 units the reader shows read-only source. Shrink the same document below
  122,880 units to resume the article. Full-page printing requires a current, ended article.

[Authoring commands](docs/authoring.md) · [API reference](https://singapore.shaulavo.dev/docs/reference/api/markdown/overview/)
