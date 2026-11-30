# Singapore

Singapore is a browser editor replacing four separate stacks: a Tree-sitter code editor with 59 grammars and 65 VS Code themes, Obsidian-style Markdown in `source`, `reveal`, and `visual` modes, an auto-growing rich composer with atomic chips, and host-ordered collaboration over WebRTC and WebSocket. A persistent AVL piece table keeps every version and stable anchors, CSS Custom Highlights paint syntax without per-token DOM spans, and `@singapore-editor/core` stays headless with zero DOM types.

## 100 MiB TypeScript benchmark

Measured on 2026-10-08 in headless Chromium on a noisy shared Linux host.

| Metric                            |         Singapore |            Monaco |    CodeMirror 6 |
| --------------------------------- | ----------------: | ----------------: | --------------: |
| First frame, median of 3          |           50.8 ms |          489.2 ms |        125.8 ms |
| End typing p50 / p95, 60 keys     |    31.7 / 32.3 ms |    47.0 / 48.6 ms |  31.8 / 32.6 ms |
| Scroll main-thread work p50 / p95 |      1.2 / 2.1 ms |    16.5 / 17.1 ms |   5.1 / 14.7 ms |
| Core deployment, gzip / brotli    | 233.5 / 191.9 KiB | 773.1 / 614.1 KiB | 62.1 / 54.2 KiB |

That run predates viewport-first highlighting, so Singapore lost full-parse highlighted open at 16.1 s for 100 MiB and hit the 30 s highlight timeout at 200 MiB. Read the [full benchmark report](docs/performance/browser-compare-2026-10-08.md).

## Quick start

`@singapore-editor/singapore` and `@singapore-editor/dom` are not on npm yet. Portable packages such as `@singapore-editor/core`, `@singapore-editor/textbuffer`, and `@singapore-editor/collaboration` are published on npm. Build staged tarballs locally with `bun install --frozen-lockfile && bun run release:tarballs`, then swap `/code` for `/markdown`, `/composer`, `/diff`, `/react`, or `/solid` with auto-imported CSS:

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
const editor = new Editor(document.getElementById('editor')!, { kit: codeEditor() })
editor.setText('const greeting = "Hello, Singapore"\n')
```

- [Docs](https://singapore.shaulavo.dev/) · [Live demo](https://singapore.shaulavo.dev/demo/) · [Benchmarks](docs/performance/browser-compare-2026-10-08.md) · [Development](docs/development.md) · [License](LICENSE)
