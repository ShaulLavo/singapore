# Singapore and CodeMirror 6 with and without editing presets

This report measures the [fixed-row control](../../../packages/editor/bench/fixedRows/README.md),
which was available under an experimental base entry during the comparison.
The [production browser editor](../../base-editor.md) has a different bundle.
The [pre-change comparison](../editor-core-2026-12-26/README.md) used that
full editor, which then cost 277.0 KiB gzip. The 233.5 KiB number in the
[October comparison](../browser-compare-2026-10-08.md) describes an earlier
build.

## Bundle size

The [deployment manifest](bundles.json) lists all emitted files and the source hash for these measurements. Sizes are in KiB. The test builds minimal public
imports separately from the benchmark pages. Vite 8.3.1 minifies for ES2023.
It counts every emitted asset, including CSS, workers and lazy chunks. Each
asset is compressed independently with gzip level 9 and with Brotli.

The tables use Node 26.12.0 and zlib 1.3.2 on Linux. A macOS rebuild with
Node 26.12.1 produced identical file hashes, raw totals and Brotli totals.
The gzip totals differed by up to 67 bytes with that build of zlib.

| Configuration | Singapore raw | CM6 raw | Singapore gzip | CM6 gzip | Singapore Brotli | CM6 Brotli |
| ------------- | ------------: | ------: | -------------: | -------: | ---------------: | ---------: |
| Bare          |         175.1 |   194.8 |           53.7 |     62.1 |             47.9 |       54.4 |
| With preset   |         214.5 |   374.2 |           66.4 |    118.9 |             58.9 |      101.9 |

The minimal base costs 55,016 gzip bytes compared with 63,633 for CodeMirror 6, a 13.5% reduction. With the two presets the reduction is 44.2%. The [clean consumer test](../../../scripts/umbrella-bundle.ts) also bundles the installed Singapore tarballs. Its exported mount function and Vite defaults produced 55.1 KiB gzip for the base and 67.7 KiB with the preset, including CSS.

The bare comparison loads Singapore's `@singapore-editor/dom/base` and
CodeMirror's `EditorView` and `EditorState`. Neither receives a plugin.
In the preset comparison both load `basicSetup`. Singapore adds shortcuts,
line numbers, folding and multiple cursors. [CodeMirror's preset](https://codemirror.net/docs/ref/#codemirror.basicSetup)
also includes search, bracket matching, completion and other extensions.
The presets differ in scope. Both of these experiments use plain text.

## How to read the tables

Each cell gives **Singapore / CodeMirror 6**. Lower is better. The host
was shared, so differences of a few tenths of a millisecond and individual
spikes can reflect scheduling. A first frame means an opportunity to paint.
No clock measures physical presentation.

- First frame starts at construction, after loading modules and generating
  the input. Open and heap figures use nearest-rank p50 across four fresh
  browser contexts per editor and size, alternating which editor goes first.
- Heap is post-GC V8 used size a second after opening. It includes the page and
  dedicated workers. Backing storage is a separate V8 counter. Neither includes
  all browser, DOM, graphics or process memory.
- Edit time is measured from a trusted keydown timestamp until a DOM observer
  sees the changed length. Frame time includes two following animation frame
  callbacks. Each location pools 80 keystrokes per editor and size.
- Scroll work counts non-overlapping main-thread time in script, events, style,
  layout and paint. Frame interval measures the time between callbacks. Each
  cell pools 240 steps of 200 px per editor and size.

## Bare editor on the repeated declaration

In the [bare run](base.json.gz), Singapore reached the first frame sooner in all 16 pairs from 10 to 200 MiB. At 1 MiB each editor was first in two pairs. Singapore used less V8 heap and had lower p50 and p95 times to a DOM edit at both locations for every size. The two medians for time from keydown to a frame were at most 0.3 ms apart. At 1 MiB CodeMirror had lower p95 scroll work (4.92 versus 14.54 ms) and shorter p95 frame intervals (16.7 versus 33.3 ms). The fourth Singapore context accounted for 12 of its 15 scroll steps over 10 ms at that size. All samples are included.

| Metric                   |         1 MiB |        10 MiB |        50 MiB |         100 MiB |         200 MiB |
| ------------------------ | ------------: | ------------: | ------------: | --------------: | --------------: |
| First frame (ms)         |   18.6 / 20.9 |   24.5 / 47.2 |  36.7 / 103.5 |    52.9 / 223.3 |    82.5 / 330.9 |
| V8 heap (MiB)            |   2.53 / 3.26 | 11.53 / 15.85 | 51.53 / 71.30 | 101.53 / 140.56 | 201.53 / 283.87 |
| V8 backing storage (MiB) | 0.175 / 0.224 | 0.178 / 0.228 | 0.190 / 0.228 |   0.206 / 0.228 |   0.236 / 0.228 |
| End edit p50 (ms)        |     1.1 / 1.3 |     0.9 / 1.2 |     0.9 / 1.4 |       0.9 / 1.4 |       0.9 / 1.2 |
| End edit p95 (ms)        |     3.7 / 5.3 |     1.8 / 2.5 |     2.0 / 4.1 |       3.1 / 3.8 |       2.1 / 3.8 |
| Middle edit p50 (ms)     |     0.8 / 1.3 |     0.8 / 1.1 |     0.9 / 1.3 |       0.8 / 1.2 |       0.8 / 1.0 |
| Middle edit p95 (ms)     |     2.1 / 5.5 |     1.1 / 1.6 |     1.5 / 1.9 |       1.1 / 9.8 |       1.4 / 1.5 |
| End frame p50 (ms)       |   31.2 / 31.4 |   31.6 / 31.6 |   31.5 / 31.4 |     31.5 / 31.3 |     31.6 / 31.5 |
| End frame p95 (ms)       |   32.1 / 32.0 |   32.1 / 32.1 |   32.0 / 31.9 |     32.0 / 32.0 |     32.1 / 32.1 |
| Middle frame p50 (ms)    |   31.5 / 31.2 |   31.7 / 31.6 |   31.4 / 31.4 |     31.6 / 31.6 |     31.6 / 31.7 |
| Middle frame p95 (ms)    |   32.0 / 32.5 |   32.1 / 32.1 |   31.9 / 32.0 |     32.0 / 32.0 |     32.1 / 32.2 |
| Scroll work p50 (ms)     |   0.20 / 0.48 |   0.18 / 0.45 |   0.17 / 1.81 |     0.22 / 3.44 |     0.22 / 0.54 |
| Scroll work p95 (ms)     |  14.54 / 4.92 |   2.12 / 2.75 |   1.92 / 3.90 |    1.89 / 13.89 |    1.93 / 23.49 |
| Frame interval p50 (ms)  |   16.7 / 16.7 |   16.7 / 16.7 |   16.7 / 16.7 |     16.7 / 16.7 |     16.7 / 16.7 |
| Frame interval p95 (ms)  |   33.3 / 16.7 |   16.7 / 16.7 |   16.7 / 16.8 |     16.7 / 16.8 |     16.7 / 16.7 |

## With each editor’s preset

In the [preset run](setup.json.gz), Singapore used less V8 heap and had lower median scroll work at all five sizes. CodeMirror reached the first frame sooner at 1 MiB, while Singapore had lower medians from 10 to 200 MiB. CodeMirror had lower p95 latency for both edit locations at 50 MiB, and for middle edits and scroll work at 10 MiB. The two presets include different features.

| Metric                   |         1 MiB |        10 MiB |        50 MiB |         100 MiB |         200 MiB |
| ------------------------ | ------------: | ------------: | ------------: | --------------: | --------------: |
| First frame (ms)         |   24.7 / 21.9 |   26.3 / 45.0 |   44.3 / 94.3 |    52.6 / 173.5 |    75.7 / 306.0 |
| V8 heap (MiB)            |   2.91 / 3.94 | 12.94 / 16.53 | 57.39 / 71.93 | 112.91 / 141.18 | 223.66 / 284.49 |
| V8 backing storage (MiB) | 0.213 / 0.377 | 0.216 / 0.381 | 0.228 / 0.381 |   0.243 / 0.381 |   0.274 / 0.381 |
| End edit p50 (ms)        |     1.0 / 1.5 |     1.0 / 1.3 |     1.7 / 1.3 |       1.1 / 1.6 |       0.7 / 1.5 |
| End edit p95 (ms)        |     2.3 / 8.7 |     3.3 / 3.7 |     8.4 / 2.8 |       2.9 / 3.4 |       1.8 / 2.4 |
| Middle edit p50 (ms)     |     0.9 / 1.3 |     1.0 / 1.2 |     1.3 / 1.3 |       1.0 / 1.5 |       0.9 / 1.4 |
| Middle edit p95 (ms)     |     1.6 / 2.0 |     4.4 / 2.1 |     3.0 / 1.8 |       1.8 / 2.6 |       1.3 / 2.1 |
| End frame p50 (ms)       |   31.6 / 31.6 |   31.8 / 31.8 |   30.6 / 31.8 |     31.6 / 31.5 |     32.0 / 31.7 |
| End frame p95 (ms)       |   38.9 / 32.2 |   32.2 / 32.3 |   32.5 / 32.1 |     32.1 / 32.2 |     32.3 / 32.3 |
| Middle frame p50 (ms)    |   31.7 / 31.7 |   31.6 / 31.8 |   31.2 / 31.7 |     31.5 / 31.5 |     31.8 / 31.7 |
| Middle frame p95 (ms)    |   32.1 / 32.2 |   55.1 / 32.2 |   32.0 / 32.3 |     80.1 / 32.5 |     32.3 / 33.2 |
| Scroll work p50 (ms)     |   0.18 / 0.85 |   0.19 / 0.72 |   0.19 / 2.83 |     0.32 / 4.43 |     0.27 / 0.73 |
| Scroll work p95 (ms)     | 10.12 / 31.60 |  25.51 / 9.14 |   3.90 / 8.82 |   18.61 / 25.13 |    2.90 / 41.77 |
| Frame interval p50 (ms)  |   16.7 / 16.7 |   16.7 / 16.7 |   16.7 / 16.7 |     16.7 / 16.7 |     16.7 / 16.7 |
| Frame interval p95 (ms)  |   33.3 / 33.4 |   66.6 / 33.4 |   33.4 / 16.8 |     50.0 / 33.4 |     16.8 / 33.4 |

## Does the layout of the text matter?

These checks use the bare editors. The [line index](../../storage/piece-table.md#line-breaks-and-visibility) keeps newline counts and a bounded cache of local offsets. It can rescan part of a block on a cache miss. These fixtures measure editing around two carets, not thousands of scattered jumps. All three inputs are synthetic ASCII.

### Repeated three-line function

The [function fixture](varied.json.gz) alternates different line widths in a fixed pattern. Singapore recorded lower median first-frame time, heap usage, edit latency and scroll work at every size. CodeMirror had lower p95 end-edit latency at 10 MiB.

| Metric                   |         1 MiB |        10 MiB |        50 MiB |         100 MiB |         200 MiB |
| ------------------------ | ------------: | ------------: | ------------: | --------------: | --------------: |
| First frame (ms)         |   16.3 / 22.2 |   23.0 / 28.7 |  34.1 / 133.6 |    63.2 / 310.5 |   141.1 / 502.9 |
| V8 heap (MiB)            |   2.53 / 3.26 | 11.53 / 15.82 | 51.53 / 71.25 | 101.53 / 140.47 | 201.53 / 282.98 |
| V8 backing storage (MiB) | 0.176 / 0.224 | 0.179 / 0.227 | 0.191 / 0.227 |   0.206 / 0.227 |   0.237 / 0.227 |
| End edit p50 (ms)        |     0.8 / 1.1 |     0.8 / 1.0 |     1.0 / 1.6 |       1.8 / 2.6 |       1.6 / 2.4 |
| End edit p95 (ms)        |     2.8 / 3.9 |     3.1 / 2.7 |     1.9 / 5.4 |      6.5 / 11.1 |       4.5 / 7.7 |
| Middle edit p50 (ms)     |     0.8 / 1.0 |     0.7 / 1.0 |     0.9 / 1.3 |       1.3 / 2.7 |       1.6 / 2.1 |
| Middle edit p95 (ms)     |     1.4 / 1.4 |     1.1 / 1.6 |     1.5 / 4.8 |       5.2 / 6.7 |       5.4 / 6.3 |
| Scroll work p50 (ms)     |   0.15 / 0.46 |   0.15 / 0.42 |   0.25 / 2.29 |     0.34 / 0.93 |     0.38 / 1.00 |
| Scroll work p95 (ms)     |  1.75 / 12.39 |   1.61 / 2.36 |   1.89 / 8.43 |    2.85 / 23.98 |    2.70 / 41.86 |

### Randomized line widths

The [mixed fixture](mixed.json.gz) chooses from 96 declarations with different lengths. Singapore had lower median first-frame time and V8 heap usage at all five sizes. It also recorded lower p50 and p95 times for both edit locations and for main-thread scroll work at each size.

| Metric                   |         1 MiB |        10 MiB |        50 MiB |         100 MiB |         200 MiB |
| ------------------------ | ------------: | ------------: | ------------: | --------------: | --------------: |
| First frame (ms)         |   16.6 / 30.8 |   23.1 / 35.6 |   38.2 / 99.6 |    60.0 / 181.3 |   104.1 / 332.1 |
| V8 heap (MiB)            |   2.53 / 3.25 | 11.53 / 15.72 | 51.53 / 70.66 | 101.53 / 139.30 | 201.53 / 281.15 |
| V8 backing storage (MiB) | 0.175 / 0.224 | 0.178 / 0.228 | 0.191 / 0.228 |   0.206 / 0.228 |   0.236 / 0.228 |
| End edit p50 (ms)        |     1.5 / 1.9 |     1.2 / 1.7 |     1.1 / 1.5 |       1.0 / 1.4 |       1.2 / 1.4 |
| End edit p95 (ms)        |     4.2 / 7.1 |     3.4 / 3.8 |     2.1 / 3.1 |       2.4 / 3.3 |       3.6 / 4.2 |
| Middle edit p50 (ms)     |     1.6 / 2.0 |     1.2 / 1.6 |     1.1 / 1.4 |       1.0 / 1.3 |       1.2 / 1.4 |
| Middle edit p95 (ms)     |     4.4 / 4.5 |     1.9 / 4.0 |     1.6 / 2.1 |       1.7 / 2.1 |       3.3 / 5.3 |
| Scroll work p50 (ms)     |   0.28 / 0.69 |   0.23 / 0.62 |   0.21 / 2.18 |     0.27 / 2.76 |     0.28 / 0.63 |
| Scroll work p95 (ms)     |   3.81 / 6.42 |   2.04 / 3.97 |   2.02 / 4.14 |    2.04 / 10.49 |    1.89 / 25.79 |

## Longer typing and scroll run

The [extended run](extended.json.gz) used eight fresh contexts per editor and size, 40 keystrokes at each location and 120 scroll steps per sample. Singapore had lower p50 and p95 edit latency at both locations at all three sizes. The 1 MiB p95 scroll result reversed between runs. Singapore recorded 11.34 ms and CodeMirror 21.70 ms in this run. At 1 MiB the first-frame medians were 0.1 ms apart. The shared host makes small timing differences hard to interpret.

| Metric                   |         1 MiB |         100 MiB |         200 MiB |
| ------------------------ | ------------: | --------------: | --------------: |
| First frame (ms)         |   20.9 / 21.0 |    68.6 / 173.9 |    84.6 / 319.4 |
| V8 heap (MiB)            |   2.53 / 3.26 | 101.53 / 140.56 | 201.53 / 283.87 |
| V8 backing storage (MiB) | 0.175 / 0.224 |   0.206 / 0.228 |   0.236 / 0.228 |
| End edit p50 (ms)        |     0.9 / 1.1 |       1.1 / 1.4 |       0.9 / 1.2 |
| End edit p95 (ms)        |     2.0 / 4.3 |       2.2 / 2.9 |       1.4 / 1.9 |
| Middle edit p50 (ms)     |     0.9 / 1.1 |       1.1 / 1.5 |       1.0 / 1.2 |
| Middle edit p95 (ms)     |     1.5 / 1.8 |       1.9 / 2.9 |       1.6 / 1.8 |
| End frame p50 (ms)       |   31.4 / 31.6 |     31.1 / 31.2 |     31.5 / 31.6 |
| End frame p95 (ms)       |   32.1 / 32.2 |     32.0 / 31.9 |     32.0 / 32.1 |
| Middle frame p50 (ms)    |   31.5 / 31.5 |     31.1 / 30.9 |     31.4 / 31.6 |
| Middle frame p95 (ms)    |   32.1 / 32.2 |     32.0 / 31.9 |     32.0 / 32.1 |
| Scroll work p50 (ms)     |   0.20 / 0.53 |     0.30 / 4.64 |     0.25 / 0.54 |
| Scroll work p95 (ms)     | 11.34 / 21.70 |    3.54 / 15.21 |    2.19 / 28.02 |
| Frame interval p50 (ms)  |   16.7 / 16.7 |     16.7 / 16.7 |     16.7 / 16.7 |
| Frame interval p95 (ms)  |   33.3 / 33.4 |     16.8 / 16.8 |     16.8 / 16.8 |

## Position lookups and index storage

The [separate Node diagnostic](positions.json) compares two Singapore builds and
CodeMirror's document model on the same 100 MiB inputs. It checks 5,000 seeded
offset-to-position round trips and 100,000 sequential line starts. Every
answer matched across all six repetitions and all engines. Values below are
nearest-rank p50 times per complete loop in milliseconds.

| Fixture and workload | Singapore at dd46c56d4 | Singapore here |   CM6 |
| -------------------- | ---------------------: | -------------: | ----: |
| Mixed, random        |                   7.56 |           9.15 | 15.02 |
| Mixed, sequential    |                   6.58 |          14.86 | 24.74 |
| Repeated, random     |                   8.38 |          10.17 | 17.78 |
| Repeated, sequential |                   6.47 |          12.41 | 27.06 |

The merged flat index was faster for these lookups. The new index used
33,104 bytes of typed arrays for the mixed input and 32,944 for the repeated
input. The earlier index used 8,388,608 bytes for either input. This storage
counter covers only Singapore's original newline index. It excludes the source
string and JavaScript object overhead. CodeMirror represents lines differently.

The [diagnostic commands](../../../bench/compare/README.md#random-position-lookups)
build all three engines with the same Bun flags. The run used Node 26.12.0
on the same CPU list as the browser runs. The scheduler recorded 7.42 seconds
of wall time and 9.10 CPU seconds, including compilation.

## Protocol and reproduction

All 160 main samples and all 48 extended samples passed geometry, text, keyboard and scroll checks. A [positive control](control.json.gz) injected 120 ms on keydown at 1 MiB. Singapore measured a 120.5 ms increase in median mutation latency. CodeMirror measured 121.2 ms. The control samples are separate from the comparison.

The checkout was based on the December 26 merge `dd46c56d4` with local editor and benchmark changes. Raw JSON includes package versions, build hashes, fixture hashes, individual timings and any failures. The host ran Linux x64 on an Intel Core i7-14700K with Node 26.12.0, Bun 1.4.4, Playwright 1.63.0 and headless Chromium 153.0.8010.12. The harness pinned both editors to the same eight logical CPUs on a shared machine. The bare and preset runs took 375.08 seconds wall and 103.63 CPU seconds.
The two width checks and the control took 388.28 seconds wall and 120.82 CPU
seconds. The extended run took 342.66 seconds wall and 101.50 CPU seconds.
These scheduler measurements exclude compilation. No job reported an
out-of-memory kill.

Follow the [comparison setup](../../../bench/compare/README.md#reproduce) through dependency installation. From `bench/compare`, adjust the CPU list for the host and use the observed measurement condition.

```sh
bun run test
bun run build --modular
run_pair() {
  name="$1"
  shift
  taskset -c 0,2,4,6,8,10,12,14 bun run bench "$@" --editors singapore,codemirror \
    --repetitions 4 --keys 20 --scroll-frames 60 --timeout 60000 \
    --condition noisy --output "./results/$name"
  node summarize.mjs "./results/$name/experiment.json"
}
run_pair base --base
run_pair setup --setup
run_pair varied --base --corpus realistic
run_pair mixed --base --corpus mixed
taskset -c 0,2,4,6,8,10,12,14 bun run bench --base --sizes 1 --repetitions 2 \
  --keys 6 --scroll-frames 60 --delay-ms 120 --condition noisy --output ./results/control
node verify-control.mjs results/base/experiment.json results/control/experiment.json
taskset -c 0,2,4,6,8,10,12,14 bun run bench --base --sizes 1,100,200 --repetitions 8 \
  --keys 40 --scroll-frames 120 --condition noisy --output ./results/extended
node summarize.mjs ./results/extended/experiment.json
```

To check the saved data without opening browsers, run `node summarize.mjs ../../docs/performance/modular-editor-2026-12-26/base.json.gz` and substitute the other file names as needed.
