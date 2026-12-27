# Singapore

Singapore is a browser editor replacing four separate stacks: a Tree-sitter code editor with 59 grammars and VS Code JSON theme support, Obsidian-style Markdown in `source`, `reveal`, and `visual` modes, an auto-growing rich composer with atomic chips, and host-ordered collaboration over WebRTC and WebSocket. A persistent AVL piece table keeps every version and stable anchors, CSS Custom Highlights paint syntax without per-token DOM spans, and `@singapore-editor/core` stays headless with zero DOM types.

## Start with the base editor

The `/base` entry includes text editing, virtual scrolling, undo and a plugin host. Give the host element a height. The browser entry imports its own CSS.

```ts
import { Editor } from '@singapore-editor/singapore/base'

const editor = new Editor(document.getElementById('editor')!)
editor.setText('hello\n')
```

For shortcuts, line numbers, folding and multiple cursors, import `basicSetup` from the same entry and pass `{ plugins: basicSetup }`. You can also [pick individual plugins](docs/base-editor.md). The root entry still supports the full editor, syntax providers and kits.

## Base editor benchmarks

Headless Chromium on a shared Linux x64 host, December 26, 2026. The bare editors opened the same 100 MiB of text without syntax highlighting. The open clock excludes module loading and fixture generation.

| Metric                            |  Singapore base |    CodeMirror 6 |
| --------------------------------- | --------------: | --------------: |
| Bare deployment, gzip / Brotli    | 53.7 / 47.9 KiB | 62.1 / 54.4 KiB |
| First frame, median of 4          |         52.9 ms |        223.3 ms |
| Post-GC JavaScript heap           |       101.5 MiB |       140.6 MiB |
| End typing to DOM edit, p50 / p95 |    0.9 / 3.1 ms |    1.4 / 3.8 ms |
| End typing to frame, p50 / p95    |  31.5 / 32.0 ms |  31.3 / 32.0 ms |
| Main-thread scroll work p50 / p95 |  0.22 / 1.89 ms | 3.44 / 13.89 ms |

The [comparison and raw samples](docs/performance/modular-editor-2026-12-26/README.md) cover 1–200 MiB, each library's optional preset, different line widths and frame timing. Singapore reached the first frame sooner in all 16 pairs from 10 to 200 MiB. At 1 MiB the pairs split evenly and CodeMirror had lower p95 scroll work. Neither editor consistently led on time from keydown to a frame.

## TypeScript with the full editor

The [full editor comparison](docs/performance/full-editor-2026-12-26/README.md) uses Singapore’s standard TypeScript worker and CodeMirror’s TypeScript setup. These medians measure the first opportunity to see syntax colors. Analysis of the rest of the file can continue afterward.

| Input   | Singapore | CodeMirror 6 |
| ------- | --------: | -----------: |
| 1 MiB   |  208.0 ms |      86.0 ms |
| 10 MiB  |  207.9 ms |      97.2 ms |
| 50 MiB  |  228.8 ms |     158.0 ms |
| 100 MiB |  251.5 ms |     234.8 ms |
| 200 MiB |  312.1 ms |     438.3 ms |

CodeMirror showed color sooner in five of eight pairs at 100 MiB. Singapore was earlier in all eight at 200 MiB. CodeMirror used less JavaScript heap at all five sizes. Deployment including the parser and lazy assets was 660.4 KiB gzip for Singapore and 160.3 KiB for CodeMirror.

<details>
<summary>October 2026 comparison with Monaco and CodeMirror 6</summary>

Headless Chromium on Linux x64, 2026-10-08. Highlighted open is from the quiet-scheduled viewport-first rerun; other rows are from the noisy baseline. Open clocks exclude module loading and fixture generation.

| Metric                                          |         Singapore |             Monaco |     CodeMirror 6 |
| ----------------------------------------------- | ----------------: | -----------------: | ---------------: |
| First-frame opportunity, median of 3            |           50.8 ms |           489.2 ms |         125.8 ms |
| Highlighted open, viewport-first, 100 / 200 MiB |  240.5 / 336.1 ms | 555.7 / 1,018.0 ms | 155.1 / 271.7 ms |
| End typing p50 / p95, 60 keys                   |    31.7 / 32.3 ms |     47.0 / 48.6 ms |   31.8 / 32.6 ms |
| Scroll main-thread work p50 / p95               |      1.2 / 2.1 ms |     16.5 / 17.1 ms |    5.1 / 14.7 ms |
| Original editor, gzip / Brotli                  | 233.5 / 191.9 KiB |  773.1 / 614.1 KiB |  62.1 / 54.2 KiB |

Read the [noisy baseline](docs/performance/browser-compare-2026-10-08.md) and [viewport-first rerun](docs/performance/browser-compare-2026-10-08-after-1021/README.md) for trade-offs on V8 heap, lazy WASM size, and whole-document parsing.

</details>

## Start with the full code editor

Install with `bun add @singapore-editor/singapore` (or `@singapore-editor/dom` and individual packages directly). Browser entries load their own CSS; `/markdown`, `/composer`, and `/diff` export kits, and `/react` and `/solid` export `<Editor />` components:

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
const editor = new Editor(document.getElementById('editor')!, { kit: codeEditor() })
editor.setText('const greeting = "Hello, Singapore"\n')
```

For a small embed, use [the optional lexical plugin](packages/lexical/README.md) with the DOM editor. It can also color the first frame while Tree-sitter or Shiki loads.

- [Docs](https://singapore.shaulavo.dev/) · [Live demo](https://singapore.shaulavo.dev/demo/) · [Benchmarks](docs/performance/README.md) · [Development](docs/development.md) · [License](LICENSE)
