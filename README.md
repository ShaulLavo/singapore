# Singapore

Singapore is a browser editor with persistent text buffers and kits for code, Markdown, composers, and diffs.

Build the staged package tarballs with `bun install --frozen-lockfile` followed by `bun run release:tarballs`.

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'

export function mount(host: HTMLElement) {
  const editor = new Editor(host, { kit: codeEditor() })
  editor.setText('const greeting = "Hello, Singapore"\n')
  return editor
}
```

Browser entries load their own CSS. React and Solid each export an `Editor` component from the umbrella's `/react` and `/solid` subpaths.

- [Documentation](https://singapore.shaulavo.dev/)
- [Development and verification](docs/development.md)
- [License](LICENSE)
