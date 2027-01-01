# Singapore’s full editor and CodeMirror 6

> These measurements predate the lexer and the single-editor rewrite.
> See the [January 1 comparison](../full-editor-2027-01-01/README.md) for
> TypeScript with Tree-sitter, a lexical preview or the lexer alone.

This run uses the original `@singapore-editor/dom` entry. The [base editor
report](../modular-editor-2026-12-26/README.md) covers the new thin entry and
optional presets. Both sets of measurements use the same comparison harness.

With TypeScript enabled, CodeMirror showed color sooner at 1, 10, 50 and
100 MiB. At 200 MiB Singapore showed color sooner in all eight pairs.
Singapore used more heap with syntax enabled and its full deployment
was larger. The smaller base editor still accepts plugins at runtime.

## Deployment

The [comparison build](../../../bench/compare/build.mjs) minifies the public
entries separately from the timing harness and counts every emitted file.
Sizes are in KiB. Gzip and Brotli apply to each file separately. Lazy assets
can make the complete deployment larger than the initial download.

| Configuration               | Singapore raw | CM6 raw | Singapore gzip | CM6 gzip | Singapore Brotli | CM6 Brotli |
| --------------------------- | ------------: | ------: | -------------: | -------: | ---------------: | ---------: |
| Full editor without plugins |         938.1 |   194.8 |          269.3 |     62.1 |            223.0 |       54.4 |
| TypeScript                  |        3227.0 |   488.5 |          660.4 |    160.3 |            536.7 |      136.4 |

Singapore’s plain entry includes the full view and editing features. CodeMirror
uses `EditorView` and `EditorState` without `basicSetup`. For TypeScript,
Singapore uses the normal [TypeScript plugin](../../../packages/tree-sitter-languages/src/typescript.ts),
its default worker and the pinned grammar. CodeMirror adds `basicSetup` and
`javascript({ typescript: true })`.

## Without language plugins

After the [pre-change run](../editor-core-2026-12-26/README.md), Singapore’s
median main-thread work per scroll step at 200 MiB fell from 14.81 to
0.72 ms. The new CodeMirror measurement was 0.75 ms, effectively a tie.
Singapore had lower p95 scroll work at every size. CodeMirror opened the
1 MiB input sooner and generally had shorter edit times in this configuration.

| Metric                   |         1 MiB |        10 MiB |        50 MiB |         100 MiB |         200 MiB |
| ------------------------ | ------------: | ------------: | ------------: | --------------: | --------------: |
| First frame (ms)         |   36.7 / 33.1 |   45.7 / 48.8 |   61.5 / 99.3 |    82.1 / 218.1 |   147.3 / 391.2 |
| V8 heap (MiB)            |   4.62 / 3.26 | 14.66 / 15.85 | 59.15 / 71.30 | 114.66 / 140.56 | 225.42 / 283.87 |
| V8 backing storage (MiB) | 0.898 / 0.224 | 0.901 / 0.228 | 0.913 / 0.228 |   0.928 / 0.228 |   0.959 / 0.228 |
| End edit p50 (ms)        |     2.5 / 2.0 |     2.5 / 1.8 |     1.7 / 1.4 |       1.7 / 1.3 |       2.0 / 1.7 |
| End edit p95 (ms)        |     4.6 / 3.5 |     6.0 / 3.1 |     4.9 / 2.9 |       4.4 / 2.6 |       3.9 / 5.1 |
| Middle edit p50 (ms)     |     2.4 / 1.7 |     2.0 / 1.8 |     1.5 / 1.2 |       1.6 / 1.3 |       1.7 / 1.8 |
| Middle edit p95 (ms)     |     4.1 / 2.7 |     3.0 / 2.5 |     2.2 / 2.1 |       4.5 / 2.3 |       3.9 / 4.9 |
| End frame p50 (ms)       |   30.0 / 30.3 |   30.0 / 30.7 |   31.2 / 31.2 |     31.4 / 31.5 |     30.8 / 30.7 |
| End frame p95 (ms)       |   31.2 / 31.6 |   31.6 / 31.6 |   32.0 / 31.9 |     32.0 / 31.9 |     31.8 / 32.0 |
| Middle frame p50 (ms)    |   29.8 / 30.4 |   30.3 / 30.5 |   31.3 / 31.4 |     31.1 / 31.4 |     30.7 / 30.4 |
| Middle frame p95 (ms)    |   31.1 / 31.6 |   31.7 / 31.9 |   32.0 / 32.0 |     31.9 / 32.0 |     31.8 / 31.6 |
| Scroll work p50 (ms)     |   0.68 / 0.65 |   0.66 / 0.68 |   0.47 / 2.00 |     0.59 / 2.98 |     0.72 / 0.75 |
| Scroll work p95 (ms)     |   1.65 / 4.00 |   1.42 / 4.21 |   1.11 / 4.07 |    1.41 / 11.90 |    2.69 / 30.70 |
| Frame interval p50 (ms)  |   16.7 / 16.7 |   16.7 / 16.7 |   16.7 / 16.7 |     16.7 / 16.7 |     16.7 / 16.7 |
| Frame interval p95 (ms)  |   16.8 / 16.7 |   16.7 / 16.8 |   16.7 / 16.7 |     16.8 / 16.7 |     16.7 / 33.3 |

## With TypeScript

CodeMirror finished first in all eight pairs at 1 and 10 MiB, seven
pairs at 50 MiB and five at 100 MiB. At 200 MiB the medians were 312.1 ms
for Singapore and 438.3 ms for CodeMirror. Singapore had lower p50 and p95
times to a DOM edit at both locations for all sizes. CodeMirror used less
V8 heap at every size.

The first Singapore 1 MiB sample took 825.9 ms to reach a first frame and
4,272.7 ms to show color. The other seven showed color in 177.0–304.6 ms.
The outlier remains in the table's sample set. Three separate instrumented
1 MiB opens took 202.5–216.4 ms to show color. They did not establish what
caused the slow sample.

| Metric                   |         1 MiB |        10 MiB |         50 MiB |         100 MiB |         200 MiB |
| ------------------------ | ------------: | ------------: | -------------: | --------------: | --------------: |
| First frame (ms)         |   58.4 / 57.9 |   62.9 / 68.6 |   89.2 / 137.7 |   110.3 / 204.1 |   162.8 / 415.3 |
| Visible color (ms)       |  208.0 / 86.0 |  207.9 / 97.2 |  228.8 / 158.0 |   251.5 / 234.8 |   312.1 / 438.3 |
| V8 heap (MiB)            |   7.67 / 4.79 | 25.72 / 17.39 | 106.13 / 72.77 | 206.56 / 142.03 | 407.46 / 285.34 |
| V8 backing storage (MiB) | 1.560 / 0.718 | 1.406 / 0.719 |  1.419 / 0.719 |   1.434 / 0.719 |   1.464 / 0.719 |
| End edit p50 (ms)        |     3.4 / 7.0 |    2.8 / 24.4 |     2.7 / 23.9 |      2.6 / 24.1 |      2.5 / 24.1 |
| End edit p95 (ms)        |   12.6 / 32.2 |    7.1 / 29.4 |     7.7 / 32.8 |      5.2 / 29.9 |      8.4 / 29.2 |
| Middle edit p50 (ms)     |     2.9 / 5.0 |    2.3 / 23.9 |     2.6 / 24.0 |      2.1 / 23.7 |      2.1 / 24.1 |
| Middle edit p95 (ms)     |     7.0 / 9.2 |    4.0 / 28.0 |     5.2 / 27.1 |      4.3 / 27.5 |      4.0 / 27.8 |
| End frame p50 (ms)       |   29.8 / 30.1 |   30.2 / 30.6 |    30.5 / 31.1 |     30.6 / 30.8 |     30.4 / 30.7 |
| End frame p95 (ms)       |   31.4 / 37.5 |  31.3 / 127.4 |    31.5 / 42.3 |    31.7 / 127.2 |     31.6 / 44.7 |
| Middle frame p50 (ms)    |   29.8 / 30.2 |   30.4 / 30.7 |    30.4 / 30.8 |     30.6 / 30.8 |     30.7 / 30.7 |
| Middle frame p95 (ms)    |   31.5 / 31.4 |  31.4 / 119.6 |   31.6 / 126.4 |    31.6 / 125.8 |    31.5 / 127.2 |
| Scroll work p50 (ms)     |   3.94 / 1.69 |   0.59 / 1.56 |    0.58 / 5.86 |     0.77 / 9.17 |     0.79 / 1.71 |
| Scroll work p95 (ms)     |  7.11 / 10.31 |   1.23 / 9.53 |   1.56 / 11.15 |    4.62 / 34.98 |    4.28 / 85.43 |
| Frame interval p50 (ms)  |   16.7 / 16.7 |   16.7 / 16.7 |    16.7 / 16.7 |     16.7 / 16.7 |     16.7 / 16.7 |
| Frame interval p95 (ms)  |   16.8 / 16.8 |   16.7 / 16.8 |    16.7 / 16.7 |     16.7 / 33.3 |     16.7 / 83.3 |

## What changed in the editor

- The full view avoids rebuilding unchanged text rows for a single-line
  edit, defers default key bindings until needed and measures whitespace
  markers on demand. Indentation folding can skip the body of a line once
  the leading whitespace and region marker are known.
- The [line index](../../storage/piece-table.md#line-breaks-and-visibility)
  stores per-block newline counts. A lookup can rescan a short part of a
  block that is absent from the cache.
- The [syntax worker](../../architecture/worker-topology.md#opening-a-large-source)
  starts loading the chosen language while the editor builds the text
  buffer. It receives at most 65,536 UTF-16 units for the normal opening
  prefix. Full analysis receives the entire revision in acknowledged parts
  of up to 2,097,152 units. This changes how the editor sends text to the
  installed parser. The grammar, query definitions and early-coverage
  limits are unchanged.

## Source delivery checks

The [earlier profile](before-transfer.json.gz) and the
[profile with bounded delivery](open-profile.json.gz) each contain three
instrumented opens at 1, 100 and 200 MiB. They are diagnostic runs on the same
shared Linux machine. Use them to see message sizes and ordering. Use the paired
tables above for comparisons with CodeMirror.

| 200 MiB input                               | Earlier delivery | Bounded delivery |
| ------------------------------------------- | ---------------: | ---------------: |
| UTF-16 units sent before the opening parse  |      209,715,200 |           65,536 |
| Maximum UTF-16 units in one full reset post |      209,715,200 |        2,097,152 |
| Largest observed post per run, ms           | 98.2, 88.2, 67.8 |    2.0, 2.9, 1.7 |

The trace stops after the first highlighted frame. The bounded runs observed
49, 37 and 37 of the 100 posts, respectively. These figures do not measure
total transfer time. The probe records all posts observed by that point and
reports a reset round trip only when the last acknowledgement arrived.

A separate [complete-parse check](complete.json.gz) used the same pinned
runtime in Chromium on macOS. The diagnostic build forces full analysis before
accepting a result. It rejects a provisional prefix, range query, missing
language, incomplete root or missing tail tokens. At 10 MiB all five source
parts were acknowledged and 1,198,376 tokens were verified. The final token
and root both ended at UTF-16 offset 10,485,760. This checks correctness and
is excluded from the Linux timing comparisons.

Each of the two runs at each size produced identical token, style and
structure hashes. A separate 1 MiB lifecycle run retained four text snapshots,
restored the original output after three edits, cancelled a superseded parse
and terminated three extra workers. After disposal, the sole remaining worker
had one document, four snapshots, four trees and no live source pins, matching
its state before opening the extra views. The [lifecycle control](../../../bench/compare/README.md#qualification-controls)
also checks that all retained source counts match.

The [open profiler](../../../bench/compare/README.md#profile-highlighted-open)
records request metadata and derived measurements. The archives here omit the
separate Chromium traces. Run `node summarize-open.mjs` on either profile or the
complete-parse archive to replay the checks. The full-document mode and
lifecycle diagnostics use build-only hooks and collect data outside the
normal editing comparison.

## Method and evidence

Cells show **Singapore / CodeMirror 6**. Timings are milliseconds. Lower is
better. These paired runs used a shared Linux x64 host (Intel Core i7-14700K)
and headless Chromium 153.0.8010.12, with Playwright 1.63.0, Node 26.12.0
and Bun 1.4.4. The checkout started at `dd46c56d4`. The [plain samples](plain.json.gz)
and [TypeScript samples](typescript.json.gz) retain build and input hashes,
tracked file changes and individual timings. Later edits to the separate base
view changed the overall source hash. Rebuilding the full entries reproduced
every served asset and minimal deployment file byte for byte.

All 120 comparisons passed input, geometry and scroll checks. Each editor
ran four times per size without a language and eight times with TypeScript.
Each fresh browser context performed 20 keystrokes at each location and
60 scroll steps of 200 px. The order of editors alternated on CPUs
0, 2, 4, 6, 8, 10, 12 and 14. Open and heap measurements use the second
of four or fourth of eight sorted observations. The scheduler recorded
629.16 seconds wall and 535.84 CPU seconds for the build and the two timed
suites. The three diagnostic opens per size at 1, 100 and 200 MiB took
9.14 seconds wall and 14.48 CPU seconds. The earlier instrumented build and
opens took 41.36 seconds wall and 57.57 CPU seconds. No job recorded an
out-of-memory kill.

The first frame and visible color clocks exclude module loading and fixture
generation. A first frame counts two animation frame callbacks. The color
clock waits for the first observed tokens, then two more callbacks.
It does not establish complete viewport coverage, physical presentation or
whole-file parsing. The [opening protocol](../../../bench/compare/README.md)
uses repeated TypeScript declarations. The fixture is synthetic.

V8 heap includes the page and dedicated workers a second after opening
and a forced garbage collection. The syntax worker can retain another
copy of the source during full analysis. Neither this counter nor backing
storage alone represents total process memory or peak memory. The [base
report](../modular-editor-2026-12-26/README.md#how-to-read-the-tables)
describes the keyboard and scroll clocks.

## Reproduce

Follow the [setup instructions](../../../bench/compare/README.md#reproduce)
through `bun run build`. Run these commands from `bench/compare` on Linux,
adjusting the CPU list and measurement condition for the host.

```sh
taskset -c 0,2,4,6,8,10,12,14 bun run bench --editors singapore,codemirror \
  --repetitions 8 --keys 20 --scroll-frames 60 --timeout 120000 \
  --condition noisy --output ./results/typescript
taskset -c 0,2,4,6,8,10,12,14 bun run bench --core --editors singapore,codemirror \
  --repetitions 4 --keys 20 --scroll-frames 60 --timeout 120000 \
  --condition noisy --output ./results/plain
node summarize.mjs ./results/typescript/experiment.json
node summarize.mjs ./results/plain/experiment.json
taskset -c 0,2,4,6,8,10,12,14 bun run bench --profile-open --open-only \
  --sizes 1,100,200 --editors singapore --repetitions 3 --timeout 90000 \
  --condition noisy --output ./results/open-profile
node summarize-open.mjs ./results/open-profile/experiment.json
```

To inspect the saved runs, give `summarize.mjs` either compressed file above.
To reproduce the complete-parse and lifecycle checks, build the diagnostic
variant separately. The saved complete parses used macOS.

```sh
bun run build:full
bun run bench --profile-open --open-only --full-document --editors singapore \
  --sizes 1,10 --repetitions 2 --timeout 180000 --condition noisy --output ./results/complete
bun run bench --profile-open --open-only --full-document --editors singapore \
  --sizes 1 --repetitions 1 --lifecycle --timeout 180000 --condition noisy --output ./results/lifecycle
node summarize-open.mjs ./results/complete/experiment.json
node summarize-open.mjs ./results/lifecycle/experiment.json
```
