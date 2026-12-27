# What Singapore actually asks the buffer to do

An independent implementation replayed **3,262 scripted editor commands** over public repository text. Chromium recorded **6,468,399 calls** into buffer and walker APIs across eight command streams. The commands are scripted. The calls, lookups, inverse edits and branch changes come from the running editor. One post-replacement phase accounted for 5.8 million calls, so pooling all calls would mainly rank that phase.

## Full editor

The full editor applied 17,664 changes to a repeated TypeScript file in one batch. This path submits the edits directly. The [Find study](../browser/README.md) measures the extra work of the Find command. The two studies implement the same one-pass idea independently, using different guards and fixtures. This trial's experimental guard allows at least 128 nonempty ranges and at most twice as many existing Pieces as ranges.

| Layout                       | CPU ms per batch | Synchronous ms per batch | MiB after session | CPU ms per ordinary key |
| ---------------------------- | ---------------: | -----------------------: | ----------------: | ----------------------: |
| AVL with both order fixes    |           121.26 |                   141.60 |             11.83 |                    3.99 |
| One-pass AVL                 |            92.64 |                   107.10 |             11.18 |                    3.86 |
| One-pass AVL with read hints |            96.15 |                   116.10 |             11.18 |                    4.17 |
| One-pass B+                  |            98.48 |                   129.05 |              8.43 |                    4.20 |

Medians of eight balanced Chromium trials. One-pass AVL used less CPU than fixed AVL in seven pairs and finished sooner in six. Pages took longer than one-pass AVL in seven. The median wall-time difference between the two AVL variants was 34.5 ms. For ordinary typing those same variants split CPU wins four each. Renderer CPU includes deferred work until the phase drains. These are not measurements of a person's input-to-paint latency.

## Mixed work and maintenance

On a held-out file built from eight copies of [Editor.ts](../../../../packages/editor/src/editor/Editor.ts), the live base editor ran 5,792 replacements, 60 reading and navigation actions, 80 typing and movement actions and 128 mixed actions including undo branches. Both tuned layouts used the one-pass builder and hints, with actual storage maintenance enabled. An identical copy of fixed AVL provides a noise control.

| Input                 | Mixed CPU ms per action, fixed / tuned AVL / tuned B+ | Final MiB, same order |
| --------------------- | ----------------------------------------------------: | --------------------: |
| Fresh                 |                                    2.51 / 2.57 / 2.62 |    4.13 / 3.85 / 2.97 |
| After 240 prior edits |                                    2.41 / 2.38 / 2.44 |    4.61 / 4.44 / 3.52 |

The fresh-document CPU gap between the tuned candidates was smaller than the difference between identical controls. The smaller page footprint persisted, although it saved less than one MiB here.

In a separate 4,608-replacement paragraph test the production scheduler reduced 4,611 Pieces to five. All layouts retired 4,606 tombstones and 278,528 UTF-16 units while keeping 201 history nodes. The test checked 74 saved anchors, undo, redo, a sibling edit and pruning. The remaining V8 memory deltas were 2.87 / 2.89 / 2.73 MiB for fixed AVL, one-pass AVL and one-pass B+. In scattered replacements the hidden spans were separated by visible text, leaving no compactable runs.

## Crossover

On a synthetic 1.2-million-Piece input after 400,000 replacements, the core including history retained **277.80 MiB on one-pass AVL and 110.59 MiB on one-pass B+**. A second experiment interleaved keystrokes at one position and 128-unit range reads elsewhere on this highly fragmented document. Each phase had 6,000 commands. The read is timed with its key when present.

| Additional reads | CPU µs, AVL / B+ | p99 µs, AVL / B+ | Paired CPU change | B+ wins |
| ---------------- | ---------------: | ---------------: | ----------------: | ------: |
| None             |    23.57 / 18.84 |    24.73 / 19.82 |                0% |     4/8 |
| Every 16 keys    |    28.82 / 22.49 |    73.85 / 30.92 |              −19% |     7/8 |
| Every 4 keys     |    32.80 / 24.11 |    82.14 / 33.50 |              −29% |     7/8 |
| Every key        |    67.90 / 35.47 |    88.56 / 44.08 |              −49% |     8/8 |

The first row illustrates why a ratio of two medians can be misleading. The median within-pair change is near zero. This is an extreme workload. Even with an extra read every key, the absolute saving is around 0.03 ms per command. Memory pressure and long scans matter more.

With eight cursors, one V8 replay favored AVL by 34% in CPU cost of B+ relative to AVL when all caller reads were omitted. Restoring the observed read mix brought the difference to 1%. On JavaScriptCore, restoring reads changed a 19% B+ penalty to a 26% saving. No single crossover applies across file shapes and engines.

## A separate renderer control

The base view issued 91 line lookups and 99 range reads per nearby eight-cursor insertion. A restricted view experiment reused unaffected rows for sorted single-line insertions on a stable, unmapped viewport. It reduced line lookups to seven near the caret group and two for distant carets. The AVL CPU drop was 3.23 → 2.66 ms per nearby key and 2.93 → 2.50 ms for distant keys. Eight balanced Chromium trials split the unmodified renderer's CPU wins four each between layouts in both placements. The experiment checked 21,636 mounted rows per layout. No viewport change ships here.

## Evidence

[Trial-level records](observations.json.gz), [call inventory](traffic.json.gz), [verification](audit.mjs) and [measurement source archive](sources.tar.gz). The [source list](SOURCES) includes SHA-256 digests. The records retain the per-phase CPU, wall and tail statistics for all 2,557 process or browser observations. The 24 pilot and nine unpaced checks are excluded from the headline comparisons. To keep the repository small, the packet omits individual call timings and raw call streams. Each original stream has a recorded hash and can be recaptured. Scheduling can change the amount of deferred work, so use the same streams within a new paired comparison.

The [exporter](export.mjs) takes a complete measurement directory. It verifies each capture hash, reads the summary of every observation using the runner's statistics library and records each input file hash. `node commands/audit.mjs` from the lab root checks the compact data and prints the primary comparisons without browser or network access.

The tests ran on a shared Intel Core i7-14700K with headless Chromium 153.0.8010.12, Node 26.12.0 and Bun 1.4.4, plus ARM64 JavaScriptCore replay on a Raspberry Pi 4. Small differences and isolated tail spikes are uncertain. Four AVL configurations passed all 236 package tests. The page experiment passed the 24-test compatible subset plus its differential checks. Authored character IDs, the complete inspector and worker integration remain unproven on pages.

### Recapture the command workload

From the lab root, use a clean disposable checkout and the versions in the [reproduction guide](../REPRODUCE.md). The source archive contains the experiment scripts, the two package manifests and their dependency locks. It excludes dependencies, generated bundles, raw user text and machine-specific staging helpers. The installed Playwright 1.63.0 Chromium shell is needed for capture. The steps below were exercised from the archive, including a fresh capture. To use the measurement-time traversal functions, apply the source patch in the reproduction guide first.

```sh
bun run extract
bun run prepare:lab
tar -xzf commands/sources.tar.gz
shasum -a 256 -c commands/SOURCES
cd editor-mix
bun install --frozen-lockfile --ignore-scripts
bun run extract
bun run build
bun run capture all
bun run compile
bun run test:all
bun run core avl bulk pages avlHint pageHint fused avlBuild pageBuild
bun run live:build
bun run test:window
node chromium.mjs alternate multi windowCalls
node window-prepare.mjs
bun full-build.mjs
node chromium.mjs probe full-dense full-pagePlus
```

Use new result names for each timing run. The original browser comparisons used CPUs 4, 6, 8 and 10 on the PC. The pressure and core runs used 16–19. Use equivalent CPU sets on the test host. Keep browser input and application versions identical within each comparison. For example, run the following in the extracted directory.

```sh
bun run browser full,full-dense full-builder full-avl,full-avlBuild,full-avlPlus,full-pageBuild 8 paced
bun run browser multi window normal,window,normalPages,windowPages 8 paced
bun run live live fresh,prior,few avl,avlPlus,twin,pagePlus 8 paced
bun run replay pressure extreme avlBuild,pageBuild 8 node pressure
bun run replay stress ceiling avl,avlBuild,pageBuild 6 node stress
bun run replay sensitivity 0,0.25,0.5,1,2 avl,bulk,pages 6 node,bun sensitivity
bun run replay maintenance paragraph,fresh,churned avl,avlBuild,pageBuild 6 node,bun maintenance
bun run summarize samples/full-builder.jsonl samples/window.jsonl samples/live.jsonl samples/pressure samples/stress samples/sensitivity samples/maintenance
```
