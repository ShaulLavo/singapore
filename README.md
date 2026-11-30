# Singapore

Singapore is a browser editor with persistent text buffers and optional syntax highlighting, search, diffs, and language services.

Build the workspace with `bun install --frozen-lockfile` followed by `bun run build`.

```ts
import { Editor } from '@singapore-editor/dom'

export function mount(host: HTMLElement) {
  const editor = new Editor(host)
  editor.setText('const greeting = "Hello, Singapore"\n')
  return editor
}
```

Give the host a height and call `editor.dispose()` when you remove the view. The browser entry loads its stylesheet through your bundler.

- [Documentation](https://singapore.shaulavo.dev/)
- [Development and verification](docs/development.md)
- [License](LICENSE)
