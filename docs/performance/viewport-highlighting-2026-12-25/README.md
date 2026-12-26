# Range cancellation in the 100k demo

These are exploratory measurements for the [viewport highlighting design](../../syntax/viewport-highlighting.md).
The [raw runs](results.jsonl) record two rounds in reverse order on an Apple M1 MacBook Air
with Chromium 156.0.8078.4, Node 26.12.1, and Bun 1.4.4. Each round uses fresh browser
contexts. The machine was in normal use. The runs establish whether cancellation reaches
the worker. Two samples per configuration cannot establish a latency percentile.

## Original experiment

The base editor comes from `fd0d84a7c`. The history build overlays the four editor
files for color history. Both builds use the same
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

## Jumping through cached rows

A separate Chromium probe on the non-isolated demo exposed a backlog that the
original bursts missed. Cached rows paint immediately, so each stop can start a
large look-ahead before the next jump.

At 1,440 by 900 pixels, wait 4.6 seconds after opening the 100k fixture. Visit
`4000 + ((7 * i) % 20) * 4500` for `i` from 0 through 19. Pause 50 ms after
each row reaches the `color` threshold above. Repeat those stops with a 45 ms
pause, then jump to row 97,000.

Before look-aheads received cancellation signals, 20 requests of about 228,000
units each were still running at the final jump. The rows mounted in 20 ms and
reached the color threshold in 3,670 ms. With cancellation, two runs reached
that threshold in 123 and 119 ms. Both peaked at two outstanding requests and
all 20 revisits in each run had colors at mount. These are individual timings.

## Continuous minimap drag

In the same 1,440 by 900 demo, press the slider at the top of the file.
Send a pointer move before each animation frame. Move down 8 pixels per frame
for 68 frames, then back at the same speed. Repeat the round trip, then move
down and back 1 pixel per frame for 100 frames each way. Keep the button down
through all six sweeps. Sample the first 30 rows at the actual scroll position
using the same color threshold.

Before preparing the destination and seeking the diagnostics cursor, 2 of 272
fast samples passed. No new query finished during the four fast sweeps. After
both changes all 272 fast and 200 slower samples passed. The first sweep
averaged 4 ms per completed range request. A sampled frame can still show the
preceding position while a request finishes.

Two additional Playwright mouse drags sampled changes in scroll position.
All 533 samples passed in one run. With different reversal points and a
minimap canvas readback, 356 of 357 passed. These observations measure
registered colors, not the time from pointer input to screen presentation.

## Reproduce the original experiment

Run from the repository root with the workspace's Playwright Chromium installed.
The commands use the editor from `c05c90a33` so the instrumentation measures
the original paint order. The patch is for this experiment only.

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
git archive c05c90a33 "$editor" | tar -x -C "$scratch"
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
and editor instrumentation. They use the Tree-sitter worker from `c05c90a33` with
the shared `supersedeDocument` message. The experimental worker patch and its
switch are absent. The driver counts only messages that target a tracked range ID.

Run these commands from the repository root. Use a new scratch directory to keep
the two builds separate.

```sh
set -e
report="$PWD/docs/performance/viewport-highlighting-2026-12-25"
scratch=$(mktemp -d)
git archive c05c90a33 | tar -x -C "$scratch"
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
