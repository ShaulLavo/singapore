# Performance records

Reports and raw data from benchmark runs. This folder is a record, not a guide. For the editor's performance posture, read the [performance concept page](https://singapore.shaulavo.dev/docs/concepts/performance/).

Most file names start with a short code (`e040-balanced-tree.md`, `e034-*.json.gz`). A report names its method and the run it describes, usually with machine and date. Its numbers describe that run only.

Tests and checks read some of the data here, and other documents link to these paths. Do not rename or move files without updating them:

- `bench/compare/*.test.mjs` read `browser-compare-2026-10-08/` and `singapore-open-2026-10-08/`.
- `examples/stress` tests and the `turbo.json` inputs read `e034-*.json.gz`.

## Reports worth reading

| Report                                                         | What it settles                                                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| [Browser editor comparison](browser-compare-2026-10-08.md)     | Singapore against Monaco and CodeMirror 6 on one fixture, with raw samples                                         |
| [Fixed-row prototype](modular-editor-2026-12-26/README.md)     | Singapore and CodeMirror 6, including different line widths and the cost of each preset                            |
| [Full editor and TypeScript](full-editor-2026-12-26/README.md) | Singapore and CodeMirror 6 with and without language support, including source delivery and complete-output checks |
| [Plain-text baseline](editor-core-2026-12-26/README.md)        | Full editor before the base entry, with raw samples                                                                |
| [AVL sequence tree](e040-balanced-tree.md)                     | Why the sequence tree is an AVL tree edited in one descent                                                         |
| [Heap cost per piece](piece-heap-cost.md)                      | What a piece costs the garbage collector                                                                           |
| [SAB transport](sab-transport-2026-09-12.md)                   | Why workers get strings instead of shared document storage                                                         |
| [Input latency](input-latency.md)                              | The paired input-latency gate and its limits                                                                       |
| [File-open first paint](first-paint.md)                        | How unprepared opens publish text before scanning for folds                                                        |
| [Lexical highlighting](lexical-languages.md)                   | First-paint colors, agreement with Tree-sitter and bundle cost by language                                         |
| [VS Code foregrounds](lexical-vscode.md)                       | Per-language color agreement across imported themes and the actual workbench handoff                               |

The other reports each cover one finished piece of work. The folders `singapore-full-parse-2026-10-08/`, `singapore-viewport-first-2026-10-08/` and `singapore-open-2026-10-08/` hold run output and traces. Reproduce the browser comparison with the commands in its report.

## Fixed-row prototype benchmarks

These historical results measure the [fixed-row prototype](../../packages/editor/bench/fixedRows/README.md) in headless Chromium on a shared Linux x64 host, December 26, 2026. The prototype runs only in benchmarks. The [browser editor](../base-editor.md) uses a different renderer that supports wrapping and inline projections. The bare editors opened the same 100 MiB of text without syntax highlighting. The open clock excludes module loading and fixture generation.

| Metric                            |       Prototype |    CodeMirror 6 |
| --------------------------------- | --------------: | --------------: |
| Bare deployment, gzip / Brotli    | 53.7 / 47.9 KiB | 62.1 / 54.4 KiB |
| First frame, median of 4          |         52.9 ms |        223.3 ms |
| Post-GC JavaScript heap           |       101.5 MiB |       140.6 MiB |
| End typing to DOM edit, p50 / p95 |    0.9 / 3.1 ms |    1.4 / 3.8 ms |
| End typing to frame, p50 / p95    |  31.5 / 32.0 ms |  31.3 / 32.0 ms |
| Main-thread scroll work p50 / p95 |  0.22 / 1.89 ms | 3.44 / 13.89 ms |

The [comparison and raw samples](modular-editor-2026-12-26/README.md) cover 1–200 MiB, each library's optional preset, different line widths and frame timing. Singapore reached the first frame sooner in all 16 pairs from 10 to 200 MiB. At 1 MiB the pairs split evenly and CodeMirror had lower p95 scroll work. Neither editor consistently led on time from keydown to a frame.

## October 2026 comparison with Monaco and CodeMirror 6

Headless Chromium on Linux x64, 2026-10-08. The highlighted open times come from the viewport-first rerun on a quiet host. The other rows come from the noisy baseline. Open clocks exclude module loading and fixture generation.

| Metric                                          |         Singapore |             Monaco |     CodeMirror 6 |
| ----------------------------------------------- | ----------------: | -----------------: | ---------------: |
| First-frame opportunity, median of 3            |           50.8 ms |           489.2 ms |         125.8 ms |
| Highlighted open, viewport-first, 100 / 200 MiB |  240.5 / 336.1 ms | 555.7 / 1,018.0 ms | 155.1 / 271.7 ms |
| End typing p50 / p95, 60 keys                   |    31.7 / 32.3 ms |     47.0 / 48.6 ms |   31.8 / 32.6 ms |
| Scroll main-thread work p50 / p95               |      1.2 / 2.1 ms |     16.5 / 17.1 ms |    5.1 / 14.7 ms |
| Original editor, gzip / Brotli                  | 233.5 / 191.9 KiB |  773.1 / 614.1 KiB |  62.1 / 54.2 KiB |

Read the [noisy baseline](browser-compare-2026-10-08.md) and [viewport-first rerun](browser-compare-2026-10-08-after-1021/README.md) for trade-offs on V8 heap, lazy WASM size, and whole-document parsing.
