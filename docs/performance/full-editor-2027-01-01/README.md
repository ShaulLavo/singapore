# Singapore and CodeMirror 6 on TypeScript

The lexer put color in Singapore's first frame in all 80 opens that used it.
CodeMirror still showed color sooner in seven of eight pairs at both 10 KB
and 200 KB, and all eight at 1 MiB. At 10 MiB the lexer alone beat CodeMirror
in all eight pairs and preview lost all eight. At 100 MiB all three Singapore
setups showed color first in every pair. Preview took 68.5 ms against
CodeMirror's 153.5 ms. Its Tree-sitter colors settled at 168.0 ms.

Singapore reached the DOM edit sooner at the median in every comparison.
At 10 and 100 MiB, median end and middle edits took 0.8 to 1.9 ms against
22.0 to 22.5 ms. Median frame times stayed near 32 ms for both editors.
CodeMirror's p95 end frame exceeded 124 ms at 1 MiB and up.

## What ran

Singapore came from [main at d3ef6dcb8](https://github.com/ShaulLavo/singapore/commit/d3ef6dcb8e0a56c94470a299e7fd55415fb631da).
All three entries mount the same production `Editor` from `@singapore-editor/dom` 0.2.27.
Only the syntax plugins change.

- Tree-sitter uses the [TypeScript plugin](../../../packages/tree-sitter-languages/src/typescript.ts) and its worker.
- Preview adds the [lexer](../../../packages/lexical/README.md#select-languages) in preview mode. **These first colors can change** when Tree-sitter replaces them.
- Lexer selects TypeScript alone. It supplies local colors without the parser's structural analysis.
- CM6 uses `codemirror` 6.0.2, view 6.44.5, state 6.7.6 and lang-javascript 6.2.5 from npm. It keeps `basicSetup` and `javascript({ typescript: true })`. Gutters are hidden. Singapore has no gutter plugin. The two editors have different editing extensions.

## Deployment

Each cell gives **initial / all** in KiB for a minified application without measurement code.
The first number includes the entry and its static JS and CSS imports. The second counts every emitted file.
Vite 8.3.1 built each entry separately. Compression applies per file.

| Setup       |             Raw |          Gzip |        Brotli |
| ----------- | --------------: | ------------: | ------------: |
| Tree-sitter | 1150.8 / 3234.6 | 320.9 / 664.5 | 266.5 / 539.9 |
| Preview     | 1164.1 / 3247.9 | 326.4 / 669.9 | 270.9 / 544.2 |
| Lexer       |   927.4 / 950.4 | 268.3 / 276.0 | 223.7 / 228.5 |
| CM6         |   493.5 / 493.5 | 161.8 / 161.8 | 137.9 / 137.9 |

Opening a file immediately requests some lazy assets. In all 36
[diagnostic opens](open-profile.json.gz), the requested files through
settlement cost 469.5 KiB for Tree-sitter, 473.8 for Preview, 223.7 for Lexer
and 137.9 for CM6 with Brotli. This estimate uses the recorded request paths,
counts each once and substitutes the minimal entry for the instrumented one.
It excludes HTML, response headers and the fixture.

## Opening and memory

Cells show **p50 / p95**. Times are in milliseconds. Final means the first settled
colors for the opening viewport. Singapore waits for the editor's `painted` status
and a visible token. Tree-sitter can paint some rows before the viewport settles.
For CM6 the first visible Lezer token counts for both clocks. The standalone lexer
has no later pass. None of these times measures a complete parse.

| File    | Setup       |   First frame |   First color |   Final color |   V8 heap (MiB) |
| ------- | ----------- | ------------: | ------------: | ------------: | --------------: |
| 10 KB   | Tree-sitter |   27.5 / 28.1 | 109.7 / 113.6 | 112.2 / 128.7 |     5.35 / 5.36 |
| 10 KB   | Preview     |   32.5 / 34.1 |   32.5 / 34.1 | 113.2 / 129.4 |     5.50 / 5.50 |
| 10 KB   | Lexer       |   32.1 / 33.6 |   32.1 / 33.6 |   32.1 / 33.6 |     3.64 / 3.64 |
| 10 KB   | CM6         |   23.9 / 34.7 |   23.9 / 34.7 |   23.9 / 34.7 |     3.39 / 3.39 |
| 200 KB  | Tree-sitter |   28.1 / 28.8 | 109.3 / 113.1 | 129.7 / 148.6 |     6.01 / 6.01 |
| 200 KB  | Preview     |   33.4 / 33.9 |   33.4 / 33.9 | 130.3 / 146.5 |     6.12 / 6.13 |
| 200 KB  | Lexer       |   29.6 / 33.6 |   29.6 / 33.6 |   29.6 / 33.6 |     3.86 / 3.86 |
| 200 KB  | CM6         |   24.1 / 34.0 |   24.1 / 34.0 |   24.1 / 34.0 |     3.69 / 3.69 |
| 1 MiB   | Tree-sitter |   29.5 / 30.8 | 111.3 / 117.3 | 127.5 / 142.2 |     7.66 / 7.67 |
| 1 MiB   | Preview     |   34.5 / 37.8 |   34.5 / 37.8 | 145.0 / 148.4 |     7.78 / 7.78 |
| 1 MiB   | Lexer       |   29.1 / 30.4 |   29.1 / 30.4 |   29.1 / 30.4 |     4.67 / 4.67 |
| 1 MiB   | CM6         |   25.3 / 26.2 |   25.3 / 26.2 |   25.3 / 26.2 |     4.81 / 4.81 |
| 10 MiB  | Tree-sitter |   33.4 / 34.5 | 110.6 / 113.1 | 128.9 / 145.2 |   25.78 / 25.95 |
| 10 MiB  | Preview     |   38.0 / 39.8 |   38.0 / 39.8 | 138.7 / 146.2 |   25.91 / 26.08 |
| 10 MiB  | Lexer       |   31.7 / 31.9 |   31.7 / 31.9 |   31.7 / 31.9 |   13.67 / 13.67 |
| 10 MiB  | CM6         |   35.2 / 36.6 |   35.2 / 36.6 |   35.2 / 36.6 |   17.41 / 17.41 |
| 100 MiB | Tree-sitter |   63.2 / 78.1 | 135.5 / 159.5 | 166.8 / 174.1 | 206.59 / 206.63 |
| 100 MiB | Preview     |   68.5 / 72.6 |   68.5 / 72.6 | 168.0 / 176.4 | 206.71 / 206.72 |
| 100 MiB | Lexer       |   62.4 / 69.4 |   62.4 / 69.4 |   62.4 / 69.4 | 103.67 / 103.67 |
| 100 MiB | CM6         | 153.5 / 164.0 | 153.5 / 164.0 | 153.5 / 164.0 | 142.05 / 142.05 |

## Typing

Each fresh context received eight trusted `q` presses at the end, then eight
`z` presses in the middle. The DOM clock runs from the key event timestamp
to the mutation observer seeing the document grow. The frame clock ends
two animation callbacks after that mutation. The harness checked the rendered
letters and their exact position in the model. Cells show **p50 / p95** in
milliseconds across 64 keystrokes per location.

| File    | Setup       |     End DOM |    End frame |  Middle DOM | Middle frame |
| ------- | ----------- | ----------: | -----------: | ----------: | -----------: |
| 10 KB   | Tree-sitter |  1.4 / 14.8 |  31.9 / 34.6 |   1.2 / 5.1 |  31.7 / 33.8 |
| 10 KB   | Preview     |  1.7 / 16.9 |  31.7 / 34.7 |   1.6 / 6.9 |  31.6 / 35.2 |
| 10 KB   | Lexer       |  2.1 / 13.2 |  31.6 / 34.5 |   1.4 / 4.2 |  31.6 / 35.1 |
| 10 KB   | CM6         |  3.4 / 16.5 |  31.4 / 34.1 |   3.5 / 8.6 |  31.4 / 33.5 |
| 200 KB  | Tree-sitter |  1.4 / 14.1 |  31.3 / 34.6 |   1.1 / 5.5 |  31.9 / 35.0 |
| 200 KB  | Preview     |  1.6 / 16.5 |  31.1 / 34.3 |   1.2 / 6.4 |  31.8 / 34.3 |
| 200 KB  | Lexer       |  2.0 / 12.0 |  31.4 / 34.8 |   1.7 / 4.9 |  31.4 / 34.1 |
| 200 KB  | CM6         |  3.6 / 10.2 |  31.4 / 33.9 |   2.8 / 7.0 |  31.5 / 33.3 |
| 1 MiB   | Tree-sitter |  1.3 / 14.9 |  31.5 / 35.9 |   1.1 / 5.3 |  31.9 / 35.3 |
| 1 MiB   | Preview     |  1.5 / 16.2 |  31.8 / 36.4 |   1.3 / 5.7 |  31.6 / 34.9 |
| 1 MiB   | Lexer       |  1.9 / 13.0 |  31.7 / 36.1 |   1.4 / 5.0 |  31.1 / 36.9 |
| 1 MiB   | CM6         | 22.2 / 29.4 | 31.1 / 124.4 |   3.2 / 7.1 |  31.5 / 34.7 |
| 10 MiB  | Tree-sitter |   1.2 / 8.3 |  32.1 / 34.6 |   0.8 / 1.6 |  32.0 / 35.2 |
| 10 MiB  | Preview     |   1.4 / 9.5 |  32.2 / 35.3 |   1.1 / 1.9 |  32.0 / 34.9 |
| 10 MiB  | Lexer       |  1.9 / 12.5 |  31.5 / 34.7 |   1.6 / 5.5 |  31.2 / 33.6 |
| 10 MiB  | CM6         | 22.3 / 29.7 | 31.2 / 124.4 | 22.1 / 25.6 |  32.0 / 35.3 |
| 100 MiB | Tree-sitter |   1.1 / 5.1 |  32.1 / 34.7 |   0.8 / 1.5 |  32.2 / 33.9 |
| 100 MiB | Preview     |   1.5 / 5.6 |  31.9 / 34.8 |   1.1 / 2.0 |  31.9 / 35.1 |
| 100 MiB | Lexer       |  1.8 / 12.6 |  31.5 / 34.1 |   1.6 / 5.5 |  30.9 / 34.1 |
| 100 MiB | CM6         | 22.5 / 30.2 | 30.9 / 124.6 | 22.0 / 25.6 |  32.0 / 35.8 |

## Scrolling

The editor returned to the top and moved 200 px per step for ten frames.
The shortest file fits ten steps. Work combines main-thread script, events,
microtasks, style, layout and paint without double counting nested spans.
Worker and compositor time are outside this measure. Cells show **p50 / p95**
in milliseconds across 80 steps. The mean work column includes both cheap
steps and more expensive row updates.

| File    | Setup       |        Work | Frame interval | Mean work |
| ------- | ----------- | ----------: | -------------: | --------: |
| 10 KB   | Tree-sitter | 0.18 / 2.74 |    16.7 / 16.7 |      1.18 |
| 10 KB   | Preview     | 0.21 / 2.80 |    16.7 / 16.7 |      1.27 |
| 10 KB   | Lexer       | 0.65 / 3.77 |    16.7 / 16.7 |      1.66 |
| 10 KB   | CM6         | 1.09 / 4.43 |    16.7 / 16.7 |      1.61 |
| 200 KB  | Tree-sitter | 0.24 / 2.19 |    16.7 / 16.7 |      1.00 |
| 200 KB  | Preview     | 0.23 / 2.29 |    16.7 / 16.7 |      1.02 |
| 200 KB  | Lexer       | 0.20 / 3.98 |    16.7 / 16.7 |      1.61 |
| 200 KB  | CM6         | 0.88 / 5.18 |    16.7 / 16.7 |      1.70 |
| 1 MiB   | Tree-sitter | 0.26 / 2.17 |    16.7 / 16.7 |      1.00 |
| 1 MiB   | Preview     | 0.28 / 2.26 |    16.7 / 16.7 |      1.05 |
| 1 MiB   | Lexer       | 0.34 / 3.40 |    16.7 / 16.7 |      1.53 |
| 1 MiB   | CM6         | 1.04 / 5.10 |    16.7 / 16.7 |      1.69 |
| 10 MiB  | Tree-sitter | 0.13 / 0.53 |    16.7 / 16.7 |      0.21 |
| 10 MiB  | Preview     | 0.91 / 1.91 |    16.7 / 16.7 |      0.92 |
| 10 MiB  | Lexer       | 0.27 / 3.61 |    16.7 / 16.7 |      1.54 |
| 10 MiB  | CM6         | 0.77 / 4.41 |    16.7 / 16.7 |      1.45 |
| 100 MiB | Tree-sitter | 0.24 / 0.52 |    16.7 / 16.7 |      0.25 |
| 100 MiB | Preview     | 1.47 / 2.42 |    16.7 / 16.7 |      1.61 |
| 100 MiB | Lexer       | 1.92 / 3.24 |    16.7 / 16.7 |      2.06 |
| 100 MiB | CM6         | 0.51 / 7.69 |    16.7 / 16.8 |      2.20 |

## Where the time went

The [open profiles](open-profile.json.gz) cover three extra opens per setup at
10 KB, 1 MiB and 100 MiB. The [edit profiles](edit-profile.json.gz) cover two
at 200 KB and 100 MiB. These runs include tracing overhead. The archives keep
the diagnostics and timing records. The commands below regenerate the larger
Chromium traces.

**Small files.** At 10 KB the ordinary synchronous mount took 17.2 ms for
CM6, 19.8 for Tree-sitter, 21.8 for Lexer and 23.5 for Preview. The three Preview profiles each installed
384 CSS highlight ranges on 48 mounted rows. Reconciling those ranges alone
took 2.3 to 2.4 ms. At 10 MiB, both Preview and CM6 mounted in 29.1 ms.
The remaining 2.8 ms first-color gap there includes waiting for a frame.

**Tree-sitter settlement.** In the three 1 MiB Preview profiles, worker
initialization took 40.7 to 40.9 ms round trip. The first range query took
40.7 to 42.3 ms and the wider follow-up took 35.5 to 35.8 ms. The first
request covered offsets 0 to 3,359 and the second reached 23,359. The editor
can display the first answer while it still reports loading. The round trips
include scheduling and delivery. Some startup overlaps mounting, so adding
these durations to the mount time would overstate the cost.

**First key.** At 200 KB the Preview end-edit p95 reached 16.5 ms against
10.2 for CM6. Every Preview edit above 10 ms was the first key of a fresh
context. In the slower of two diagnostic runs, applying the first edit took
11.1 ms versus 1.9 for the second. The first application included 5.1 ms
to render the change, of which 1.9 went to projecting tokens and 1.8 to
updating the view. The other first edit took 4.0 ms to apply. The control
had a larger p95 swing than the difference between editors.

**Scrolling.** At 100 MiB, Preview and Lexer spent more time on a typical
step. In the first diagnostic trace, median Chromium paint and prepaint
work was 1.08 ms for Preview and 1.41 for Lexer against 0.02 for CM6.
CM6 did little work on most steps and more in bursts. Its measured p95
was 7.69 ms against 2.42 and 3.24, and its mean was higher too. All four
setups kept a 16.7 ms median frame interval.

I would test two changes first. Limit synchronous highlighting to the
36 visible rows and defer the extra 12 until needed. Measure both the
first paint and repaint work during scrolling. Then test settling the
viewport after the first worker answer that covers it, leaving the wider
query for prefetch. That needs a coverage check so a partial answer
cannot clear provisional colors too early. Neither change is in these builds.

## Method and evidence

The [raw comparison](typescript.json.gz) contains 160 opens in headless Chromium
153.0.8010.12 on a 16 GiB Apple M1 with Playwright 1.63.0, Node 26.12.1 and
Bun 1.4.4. Each size ran in two batches of four rounds. Each round paired the
three Singapore setups with the same CM6 observation. The order was Tree-sitter,
Preview, Lexer, CM6, then the reverse, alternating for eight rounds. Each open
used a fresh context. The archive preserves batch start times and numbers
repetitions across the two batches. No samples were discarded.

The [fixture](../../../bench/compare/fixture.mjs) repeats the same short ASCII
TypeScript declaration, cut at the requested length. KB means 1,000 bytes and
MiB means 1,048,576. Each editor had 1280 × 720 pixels, device scale one, 14 px
monospace text, 20 px rows and no wrapping. These are synthetic files.
The V8 heap sums the page and its dedicated workers after a one-second wait
and forced GC. It excludes backing storage and cannot tell us process memory.

The [December run](../full-editor-2026-12-26/README.md) and this one start after
loading the page modules and generating the file. Both include any worker startup,
lazy module and grammar loading after construction starts. December waited two
animation callbacks, looked for a token anywhere in the mounted rows, then waited
two more callbacks even for synchronous color. This run checks before paint and
timestamps the following callback. Text and color can share the same frame.
The [probe](../../../bench/compare/colors.ts) checks that a nonblank token's text
rectangle intersects the scroll viewport and its computed foreground differs from
the surrounding text. It uses no fixed palette. The first and final tokens in
these samples were the visible `export` on the first line. Frame opportunities
do not establish when a physical display updated.

This was a noisy run. The [first pair](aa-start.json.gz) and the
[16-open control](aa.json.gz) used Preview twice per pair on the same 1 MiB
file before comparing editors. The first pair alone varied from 53.6 to
34.9 ms for first color and 172.2 to 145.9 ms for settlement. That spread
exceeds the small-file gaps. The table below uses the subsequent eight pairs
to compare medians. Battery charge was above 85% and low power mode was off. The machine switched to AC during the 1 MiB batches. After the
matrix, the [AC control](aa-ac.json.gz) repeated the same 16 opens.
Here are the two sides of each control, grouped by even and odd repetition.

| Power   | First color |   Final color |   End DOM | Middle DOM |   End frame | Middle frame | Scroll work |
| ------- | ----------: | ------------: | --------: | ---------: | ----------: | -----------: | ----------: |
| Battery | 34.6 / 34.6 | 129.6 / 145.6 | 1.5 / 1.5 |  1.3 / 1.2 | 31.7 / 31.8 |  31.7 / 31.8 | 0.27 / 0.24 |
| AC      | 34.9 / 34.5 | 142.3 / 129.0 | 1.4 / 1.5 |  1.2 / 1.2 | 32.0 / 31.5 |  31.9 / 31.6 | 0.23 / 0.23 |

These cells are paired medians in ms. The controls varied by up to 0.4 ms
for first color, 16.0 ms for settlement and 0.5 ms for the median key frame.
The AC end-edit p95 varied from 8.4 to 16.7 ms. I would not rank the
100 MiB settlement times or small differences in keypress tails on these data.

Nearest rank matches the December report. For eight opens the median is the
fourth sorted value and p95 is the slowest. The old Linux sample of 825.9 ms
to a frame and 4,272.7 ms to color did not recur. At 1 MiB the slowest
Tree-sitter-only frame here took 30.8 ms and the slowest first color took
117.3 ms. These runs cannot establish what delayed the December sample.

## Reproduce

Follow the [setup instructions](../../../bench/compare/README.md#reproduce)
through `bun run build`. Run these commands in `bench/compare`. The single
matrix command combines the short batches used here.

```sh
options="--condition noisy --keys 8 --scroll-frames 10 --timeout 15000"
editors=singapore,preview,lexer,codemirror
node run.mjs $options --editors preview --sizes 1 --repetitions 16 --output results/aa
node run.mjs $options --editors "$editors" --sizes 10KB,200KB,1,10,100 \
  --repetitions 8 --output results/typescript
node summarize.mjs results/typescript/experiment.json
node run.mjs --condition noisy --profile-open --open-only --sizes 10KB,1,100 \
  --editors "$editors" --repetitions 3 --output results/open-profile
node run.mjs --condition noisy --profile-open --sizes 200KB,100 --editors "$editors" \
  --repetitions 2 --keys 2 --scroll-frames 10 --output results/edit-profile
```

Pass the downloaded `typescript.json.gz` to `node summarize.mjs` to check
the archive and reproduce the percentiles without opening a browser.
