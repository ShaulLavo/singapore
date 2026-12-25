# Range cancellation in the 100k demo

These are exploratory measurements for the [viewport highlighting design](../../syntax/viewport-highlighting.md).
The [raw runs](results.jsonl) record two rounds in reverse order on an Apple M1 MacBook Air
with Chromium 156.0.8078.4, Node 26.12.1, and Bun 1.4.4. Each round uses fresh browser
contexts. The machine was in normal use. The runs establish whether cancellation reaches
the worker. Two samples per configuration cannot establish a latency percentile.

## Original experiment

The base editor comes from `fd0d84a7c`. The history build overlays the four editor
files from the color history prototype. Both builds use the same
[experimental patch](experiment.patch) for observation and a switchable cancellation
message. The [driver](trace.mjs) checks which editor module Chromium actually loaded.

| Mode       | Vite response headers                   | Behavior when the client aborts a posted range                       |
| ---------- | --------------------------------------- | -------------------------------------------------------------------- |
| `default`  | Demo defaults                           | Reject the caller's promise.                                         |
| `isolated` | COOP `same-origin`, COEP `require-corp` | Set the existing shared cancellation flag.                           |
| `message`  | Demo defaults                           | Send `supersedeRange` for the worker request ID and runtime session. |

The driver records `crossOriginIsolated`, the presence of `SharedArrayBuffer`, and how
many posted range requests carry a cancellation buffer. The message path runs only
when no buffer exists. The worker checks the ID in its existing cancellation context
and forgets the ID when the task settles. No run changes admission, range size,
warm-up, prefetch, or rendering order.

## What a sample measures

The viewport is 1,500 by 900 pixels. Rows are 21 pixels high and numbered from zero.
The test waits for complete initial viewport coverage and then another 3.5 seconds.
It jumps to row 5,000, returns to the top, and drives two scroll bursts.

| Burst   | Starting row | Steps | Rows per step | Delay after each animation frame | Final jump |
| ------- | -----------: | ----: | ------------: | -------------------------------: | ---------: |
| `short` |            0 |    45 |            60 |                            30 ms |     30,000 |
| `long`  |       30,000 |    34 |           700 |                            18 ms |     87,000 |

The starting row is the arithmetic origin for each burst. After the first jump the
driver returns to the top, so the first move in the long burst goes directly to
30,700. After the second jump it revisits row 5,000. The idle control jumps to row
97,000, then returns to the top. The driver preserves the pauses in the original
trace. The extra wait for full coverage can extend a pause on a cache hit.

- `posted` counts `queryRange` messages for the fixture. `pending` counts those
  still awaiting worker replies at the end of the burst, even if their promises
  have already rejected. `peak` includes the newly posted request.
- `messages` counts explicit range cancellations associated with requests in the
  burst. `superseded` and `completed` count replies reporting that cancellation
  reason or a full answer by the end of the sequence. A message can arrive too late.
- `small`, `large`, and `idle` describe the three final jumps. All times start at
  the scroll assignment. `mount` is the first sampled frame containing the target's
  seventh row. `color` is the first with more than 460 registered token ranges across
  the first 30 target rows. `firstColors` is the count at mount.
- `full` is the first frame where `SyntaxViewport.#rangeCoveredByComplete` covers
  the whole output of `getVisibleSyntaxRange()`. This includes overscan. `units` is
  the size of that window in UTF-16 units. Missing observations time out after 12 seconds.
- `post` and `reply` time the first range posted after a jump. It can be speculative.
  A null field means the event had not occurred when the sample ended.
- `firstMs` measures the first `renderTokenHighlights` call in the first row render
  after the jump. `extraCalls` and `extraMs` measure nested calls during that render's
  synchronous `reportViewportChange`. These are JavaScript durations. They exclude
  browser rasterization and do not measure the savings from a hypothetical single pass.

The frame samples read the highlight registry. They cannot establish whether the
compositor presented a flash. The earlier Linux frame captures used a separate probe.

## Reproduce the original experiment

Run from the repository root with the history files present and the workspace's
Playwright Chromium installed. The commands build disposable copies outside the
checkout. The patch is for this experiment only.

```sh
set -e
report="$PWD/docs/performance/viewport-highlighting-2026-12-25"
editor=packages/editor/src/editor/language
scratch=$(mktemp -d)
git archive fd0d84a7c | tar -x -C "$scratch"
(
  cd "$scratch"
  bun install --frozen-lockfile
  bun run build --filter='@singapore-editor/example-app^...'
  git apply "$report/experiment.patch"
  bun run --cwd packages/tree-sitter build
  bun run --cwd packages/editor build
  cp -R packages/editor/dist packages/editor/base-dist
)
for name in recentSyntaxRanges syntaxRangeCache syntaxRangePaint syntaxViewport
do
  cp "$editor/$name.ts" "$scratch/$editor/"
done
(
  cd "$scratch"
  git apply --include="$editor/syntaxViewport.ts" "$report/experiment.patch"
  bun run --cwd packages/editor build
  cp -R packages/editor/dist packages/editor/history-dist
  cp "$report/trace.mjs" examples/app/
  cd examples/app
  node trace.mjs 2 > "$scratch/results.jsonl"
)
echo "$scratch/results.jsonl"
```

The first argument sets the number of rounds. To restrict a run to one comparison,
append the desired builds and modes, for example
`node trace.mjs 2 history:default history:message`. Keep the scratch directory until
you have saved the results.

## Verify the implementation

The [implementation runs](implemented.jsonl) use the same fixture, color history,
and editor instrumentation. They use the working tree's Tree-sitter worker with
the shared `supersedeDocument` message. The experimental worker patch and its
switch are absent. The driver counts only messages that target a tracked range ID.

Run these commands from the repository root. Use a new scratch directory to keep
the two builds separate.

```sh
set -e
report="$PWD/docs/performance/viewport-highlighting-2026-12-25"
editor=packages/editor/src/editor/language
worker=packages/tree-sitter/src/treeSitter
scratch=$(mktemp -d)
git archive fd0d84a7c | tar -x -C "$scratch"
for name in recentSyntaxRanges syntaxRangeCache syntaxRangePaint syntaxViewport
do
  cp "$editor/$name.ts" "$scratch/$editor/"
done
for name in types workerClient treeSitterWorkerMain
do
  cp "$worker/$name.ts" "$scratch/$worker/"
done
(
  cd "$scratch"
  git apply --include='packages/editor/*' "$report/experiment.patch"
  bun install --frozen-lockfile
  bun run build --filter='@singapore-editor/example-app^...'
  cp -R packages/editor/dist packages/editor/history-dist
  cp "$report/trace.mjs" examples/app/
  cd examples/app
  node trace.mjs 2 history:default history:isolated > "$scratch/implemented.jsonl"
)
echo "$scratch/implemented.jsonl"
```
