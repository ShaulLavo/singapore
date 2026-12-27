# Building the AVL tree once for a large batch

The [builder](../../packages/textbuffer/src/batch.ts) applies only to 256 or more nonempty source ranges in one visible original Piece without authored character IDs. This keeps the optimization off fragmented documents and ordinary typing. The 256 threshold is the smallest fresh-file case confirmed in the [buffer study](https://github.com/ShaulLavo/singapore/blob/684fd08e2de2732b66e1b95850b2c001e62b44fd/docs/performance/buffer-lab/crossover/RESULTS.md). Smaller batches still work incrementally.

## Cold calls

On 2026-12-27 the [paired runner](../../packages/textbuffer/bench/original-batch.mjs) compared the compiled package at [main after #330](https://github.com/ShaulLavo/singapore/commit/3c4731b718f6a4cda500d13395f2156fe5ba1c14) with this change. Each pair used separate fresh Node 26.12.0 processes, alternating order on the same four logical CPUs (0, 2, 12, 14) of a shared Linux i7-14700K. The runner checked the final text and retained snapshots outside timing. The table shows medians of 16 pairs in milliseconds, main then builder. Process CPU includes background work and can exceed wall time.

| Timed batch                                       |          CPU ms |        Wall ms | Pairs using less CPU |
| ------------------------------------------------- | --------------: | -------------: | -------------------: |
| 255 replacements                                  |    10.68 / 9.74 |    7.37 / 6.19 |                 6/16 |
| 256 replacements                                  |    11.31 / 4.11 |    7.73 / 2.83 |                16/16 |
| 4,096 replacements                                |   70.58 / 40.03 |  38.57 / 21.15 |                16/16 |
| 20,000 replacements                               | 270.70 / 117.34 | 142.84 / 62.08 |                16/16 |
| 4,096 deletions                                   |   47.16 / 19.44 |  23.75 / 10.22 |                16/16 |
| 4,096 after one edit                              |   78.20 / 68.52 |  42.40 / 36.93 |                11/16 |
| 4,096 repeated on the same file                   |   41.61 / 54.97 |  19.80 / 26.97 |                 1/16 |
| 4,096 after 512 on another file and one edit here |   53.37 / 59.79 |  25.61 / 27.97 |                 5/16 |

Each line contains `const value = 1` and LF. Replacements change the five-letter name to a different five-letter name. The prior edit capitalizes the first character. Setup calls are excluded from the table.

**The second call can cost more.** After a first batch of 4,096, the next 4,096 replacements run incrementally on both trees. Together the two calls took 116.45 / 97.92 CPU ms and 56.80 / 48.90 wall ms. The candidate used less total CPU in 15 of 16 pairs. In the two-file case total wall time split evenly, with medians of 36.83 / 34.15 ms.

## Why check the first fallback?

The [structural probes](../../packages/textbuffer/bench/probes.mjs) counted 61,842 joins and 106,477 node summaries on main for the fresh 4,096 replacements. Direct construction created and summarized exactly 12,290 nodes, with zero joins. Both appended 4,097 index slots because one replacement crossed a chunk boundary.

On the same-file repeat, the starting trees had the same height but different shapes. Incremental editing copied 8,194 / 10,033 nodes and made 57,756 / 55,105 joins. With V8's JIT disabled, median CPU for the repeat was still higher at 47.27 / 61.49 ms across 12 pairs. That rules out attributing the whole difference to compiling the incremental path. The two calls together used less CPU in all 12 pairs. On the file with just one prior edit, every instrumented count matched. The two-file case also changes which code ran earlier in the process without changing the target tree. Those timings include process and scheduling effects on a busy machine.

## Editor check

A separate Playwright run timed synchronous `editor.edit` in a new page per sample, using the base editor with `setText`. Every sample checked text, undo and redo outside timing. These are wall milliseconds over eight alternating pairs per case on logical CPUs 4, 6, 8 and 10 of the same shared host. They exclude paint.

| Timed batch                                       |   Chromium 153 |    WebKit 26.6 |
| ------------------------------------------------- | -------------: | -------------: |
| 20,000 replacements                               | 100.75 / 55.40 | 103.50 / 61.00 |
| 4,096 after one edit                              |  27.25 / 31.05 |  37.50 / 39.50 |
| 4,096 repeated                                    |  17.45 / 18.20 |  14.50 / 20.50 |
| 4,096 after 512 on another file and one edit here |  22.30 / 23.35 |  20.50 / 28.50 |

The one-prior-edit case was slower in both browser samples despite identical tree work. A follow-up rotated two copies of each bundle through all four positions over 16 trials. The two main copies had Chromium medians of 26.70 and 24.20 ms, compared with 25.70 and 23.85 ms for the builder copies. In WebKit those medians were 26.0 and 25.5 ms versus 26.5 and 27.0 ms. Averaging the duplicates within each trial, the builder was faster in 7/16 Chromium and 6/16 WebKit trials. The size of the difference varied substantially between runs. These samples cannot exclude a cold fallback penalty.

## Reproduce the buffer comparison

Build both revisions with `bun install --frozen-lockfile` and `bun run --cwd packages/textbuffer build`. Keep the first build's dist directory intact. Run from the new checkout, passing both dist directories. Each JSON line contains the final call and the whole sequence. The second invocation disables V8's JIT for a control.

```sh
node packages/textbuffer/bench/original-batch.mjs "$BASE_DIST" packages/textbuffer/dist 16
node --jitless packages/textbuffer/bench/original-batch.mjs "$BASE_DIST" packages/textbuffer/dist 12
bun run --cwd packages/textbuffer bench:check
```
