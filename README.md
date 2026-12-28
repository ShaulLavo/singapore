# Singapore

Singapore is a browser editor for code, Markdown, rich text messages and collaborative editing. It ships Tree-sitter grammars, VS Code JSON theme support, Markdown source, reveal, visual and preview modes, and collaboration over WebRTC and WebSocket. The core text buffer works without a DOM.

## Start with plain text

Install `@singapore-editor/singapore` with your package manager. Give the host element a height, for example `<div id="editor" style="height:20rem"></div>`. Mount it on the client. Browser entries load their own CSS.

```ts
import { Editor } from '@singapore-editor/singapore'

const host = document.getElementById('editor')!
const editor = new Editor(host, { defaultText: 'hello', wordWrap: true })
```

For a blank document, use `defaultText: ''` with npm version 0.0.7. In this checkout, `new Editor(host)` accepts input immediately. Call `editor.dispose()` when the view closes.

## Add line numbers and TypeScript

This example uses the **unreleased workspace packages**. [Build the checkout](docs/development.md#set-up) and include `@singapore-editor/tree-sitter-languages` in the app. With only one grammar installed, unnamed text uses that grammar.

```ts
import { Editor, lineNumbers } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const host = document.getElementById('editor')!
const editor = new Editor(host, {
  defaultText: 'const answer: number = 42',
  wordWrap: true,
  plugins: [lineNumbers(), typescript()],
})
```

Change the font with `editor.update({ fontSize: 16 })`. Remove both plugins with `editor.update({ plugins: [] })`. The text, wrapping, selection and undo history stay in place. See the [package examples](packages/singapore/README.md) and the [one-editor design](docs/architecture/editor-api.md).

For a ready-made setup, import `codeEditor` from `@singapore-editor/singapore/code` and use `new Editor(host, codeEditor())`. The [code preset](packages/singapore/src/code.ts) returns an ordinary options object. To extend it, use `const code = codeEditor()` and pass `{ ...code, plugins: [code.plugins, typescript()] }`.

The [optional lexical plugin](packages/lexical/README.md) colors the first frame locally. Use it on its own or to preview colors while Tree-sitter or Shiki loads.

## Fixed-row prototype benchmarks

These historical results measure the [fixed-row prototype](packages/editor/bench/fixedRows/README.md) in headless Chromium on a shared Linux x64 host, December 26, 2026. It remains a benchmark fixture. The [browser editor](docs/base-editor.md) above ships a larger renderer with wrapping and inline projections. The bare editors opened the same 100 MiB of text without syntax highlighting. The open clock excludes module loading and fixture generation.

| Metric                            |  Singapore base |    CodeMirror 6 |
| --------------------------------- | --------------: | --------------: |
| Bare deployment, gzip / Brotli    | 53.7 / 47.9 KiB | 62.1 / 54.4 KiB |
| First frame, median of 4          |         52.9 ms |        223.3 ms |
| Post-GC JavaScript heap           |       101.5 MiB |       140.6 MiB |
| End typing to DOM edit, p50 / p95 |    0.9 / 3.1 ms |    1.4 / 3.8 ms |
| End typing to frame, p50 / p95    |  31.5 / 32.0 ms |  31.3 / 32.0 ms |
| Main-thread scroll work p50 / p95 |  0.22 / 1.89 ms | 3.44 / 13.89 ms |

The [comparison and raw samples](docs/performance/modular-editor-2026-12-26/README.md) cover 1–200 MiB, each library's optional preset, different line widths and frame timing. Singapore reached the first frame sooner in all 16 pairs from 10 to 200 MiB. At 1 MiB the pairs split evenly and CodeMirror had lower p95 scroll work. Neither editor consistently led on time from keydown to a frame.

## TypeScript benchmarks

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

- [Docs](https://singapore.shaulavo.dev/) · [Live demo](https://singapore.shaulavo.dev/demo/) · [Benchmarks](docs/performance/README.md) · [Development](docs/development.md) · [License](LICENSE)
