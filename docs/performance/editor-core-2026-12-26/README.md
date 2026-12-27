# Singapore and CodeMirror 6 without language plugins

This run compares the browser editors at Singapore commit `dd46c56d4` (December 26, 2026).
The only working tree changes were in the [comparison harness](../../../bench/compare/README.md).
Both editors opened the same repeated TypeScript declarations as plain text. Singapore
used `@singapore-editor/dom` 0.2.21 with no plugins. CodeMirror used `@codemirror/view`
6.43.14 and `@codemirror/state` 6.7.6 without `basicSetup` or a language extension.
The editors still differ in built-in features. This experiment leaves parser speed and
syntax painting to a separate comparison.

## Where the editors differ

- Singapore reached its first frame later in all four 1 MiB pairs and earlier in all 16 pairs at 10–200 MiB. At 1 MiB the first Singapore run took 119.3 ms. Even its fastest run (35.8 ms) trailed CodeMirror's slowest (27.1 ms).
- CodeMirror had lower median key-to-edit latency in all ten combinations of size and typing location. The frame callback times were within 0.4 ms at the median, too close to call on this host.
- Singapore used more JavaScript heap from 1 through 100 MiB and less at 200 MiB. V8 reported more backing storage for Singapore at every size. These counters alone cannot establish a total memory winner.
- At 200 MiB Singapore's median main-thread scroll work ranged from 14.47 to 15.09 ms across runs. CodeMirror's ranged from 0.52 to 0.76 ms. Singapore still had lower p95 work in every pair at every size. At 100 MiB its p95 frame interval was longer despite lower main-thread work. The measurements do not establish why.

## Core deployment

The build measured the minimal browser entries with no instrumentation. Totals include
all emitted files, including CSS and lazy chunks. They can exceed the first page load.

| Editor       | Minified KiB | Gzip KiB | Brotli KiB |
| ------------ | -----------: | -------: | ---------: |
| Singapore    |        972.1 |    277.0 |      229.5 |
| CodeMirror 6 |        194.8 |     62.1 |       54.4 |

The gzip gap is 214.9 KiB. The [October baseline](../browser-compare-2026-10-08.md)
measured Singapore at 233.5 KiB with an earlier editor version and package layout.

## Browser comparison

The Linux x64 host shared its Intel Core i7-14700K with other jobs. Treat small
differences and isolated spikes as inconclusive. Both editors used the same eight
logical CPUs, Playwright 1.63.0 and headless Chromium 153.0.8010.12. Each size ran
four times per editor in alternating order with fresh browser contexts, a 1280 × 720
viewport, 14 px monospace text, 20 px lines and wrapping off.

Each cell gives **Singapore / CodeMirror 6**. Timings are milliseconds. First frame
and post-GC V8 heap use the second of four sorted observations (nearest-rank p50).
The open clock excludes module loading and fixture generation. Heap includes the
page and benchmark code. It excludes DOM and GPU allocations.

| Metric                   |       1 MiB |        10 MiB |        50 MiB |         100 MiB |         200 MiB |
| ------------------------ | ----------: | ------------: | ------------: | --------------: | --------------: |
| First frame              | 46.3 / 25.6 |   39.1 / 44.9 |  70.7 / 113.3 |    71.3 / 168.0 |   148.9 / 377.5 |
| JS heap (MiB)            | 5.25 / 3.26 | 19.04 / 15.85 | 79.98 / 71.31 | 156.12 / 140.56 | 266.05 / 283.87 |
| V8 backing storage (MiB) | 0.99 / 0.23 |   1.93 / 0.23 |   4.93 / 0.23 |     8.93 / 0.23 |    16.93 / 0.23 |

### Typing

The benchmark pools 80 keystrokes per location for each editor and size. Edit time runs from the key event timestamp until a DOM observer detects the length increase. Frame time includes two subsequent animation frame callbacks. This can hide differences in editing work. Neither clock measures physical presentation.

| Metric              |       1 MiB |      10 MiB |      50 MiB |     100 MiB |     200 MiB |
| ------------------- | ----------: | ----------: | ----------: | ----------: | ----------: |
| Edit at end p50     |   2.1 / 1.2 |   1.9 / 1.3 |   1.8 / 1.5 |   2.1 / 1.2 |   1.8 / 1.5 |
| Edit at end p95     |   7.2 / 2.9 |   4.6 / 3.1 |   4.2 / 3.7 |   7.9 / 3.3 |   4.3 / 4.2 |
| Edit in middle p50  |   1.6 / 1.2 |   1.6 / 1.3 |   1.8 / 1.2 |   1.7 / 1.2 |   1.6 / 1.3 |
| Edit in middle p95  |   2.8 / 2.0 |   2.5 / 2.4 |   2.7 / 3.0 |   5.6 / 1.8 |   2.1 / 3.1 |
| Frame at end p50    | 31.0 / 31.4 | 31.5 / 31.4 | 31.5 / 31.4 | 31.2 / 31.5 | 31.2 / 31.2 |
| Frame at end p95    | 32.0 / 32.1 | 32.0 / 31.9 | 32.0 / 32.1 | 32.0 / 32.1 | 31.9 / 32.1 |
| Frame in middle p50 | 31.4 / 31.4 | 31.4 / 31.3 | 31.4 / 31.6 | 31.4 / 31.6 | 31.3 / 31.4 |
| Frame in middle p95 | 32.0 / 32.0 | 31.9 / 31.9 | 32.0 / 32.1 | 32.1 / 32.0 | 31.9 / 32.1 |

### Scrolling

Each group includes 240 steps of 200 px. Work counts non-overlapping main-thread spans for script, events, layout, style and paint within each step. The interval measures time between frame callbacks. The two can differ because a browser can finish its work before the next frame.

| Metric             |       1 MiB |      10 MiB |      50 MiB |      100 MiB |       200 MiB |
| ------------------ | ----------: | ----------: | ----------: | -----------: | ------------: |
| Work p50           | 0.40 / 0.46 | 0.44 / 0.54 | 0.45 / 1.81 |  0.53 / 2.85 |  14.81 / 0.57 |
| Work p95           | 0.78 / 2.93 | 1.02 / 9.59 | 0.96 / 3.93 | 1.18 / 13.78 | 15.72 / 27.92 |
| Frame interval p50 | 16.7 / 16.7 | 16.7 / 16.7 | 16.7 / 16.7 |  16.7 / 16.7 |   16.7 / 16.7 |
| Frame interval p95 | 16.8 / 16.7 | 16.7 / 33.3 | 16.8 / 16.8 |  33.4 / 16.8 |   16.8 / 16.8 |

All 40 samples passed the geometry, input and scroll checks. Both editors reported
plain text in every sample, had no dedicated workers at heap collection and reached
a scroll position of 12,000 px. The scheduler recorded 190.56 seconds of wall time
and 80.68 CPU seconds for the entire run, with no out-of-memory kills.

## Reproduce

Use Bun 1.4.4 and Node 26.12.0. Follow the [setup steps](../../../bench/compare/README.md#reproduce)
through `bun run build`, then run these commands from `bench/compare` on Linux. Adjust
the CPU list for the host and record the observed load.

```sh
taskset -c 0,2,4,6,8,10,12,14 bun run bench --core --editors singapore,codemirror \
  --repetitions 4 --keys 20 --scroll-frames 60 --timeout 120000 \
  --condition noisy --output ./results/editor
node summarize.mjs ./results/editor/experiment.json
```

To verify the [saved samples](experiment.json.gz) and regenerate the tables' source data,
run `node summarize.mjs ../../docs/performance/editor-core-2026-12-26/experiment.json.gz`
from the same directory.
