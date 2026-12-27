# Measure the editor around the buffer

**For Find → Replace All, index the sorted edits once.** In this workload, moving off-screen highlights dominated the time. Changing storage helped the plain editing API. Keeping the existing tree and changing only how the Find plugin moves matches had a much larger effect on the full command.

## Four-way comparison

Eight trials per engine and build, with the layout order balanced and the starting scenario rotated. Values below are median synchronous call times in milliseconds. The same text and replacements go through either `editor.edit` or the Find plugin's literal Replace All command. All four configurations keep the precision and local-repair fixes. The second uses the [guarded direct builder](../ranked/dispatch.mjs). The third changes only the [range projector](projection.mjs). The fourth uses both. These are experimental bundle substitutions.

| Engine and operation  | Existing AVL | Direct AVL | Indexed Find |   Both |
| --------------------- | -----------: | ---------: | -----------: | -----: |
| Chromium, edit 20,000 |        87.85 |      55.85 |        87.35 |  56.05 |
| Chromium, Find 4,096  |       176.25 |     173.70 |        31.70 |  26.55 |
| Chromium, Find 20,000 |     3,862.35 |   3,678.90 |       121.30 |  81.50 |
| WebKit, edit 20,000   |       104.00 |      84.00 |       125.00 | 136.50 |
| WebKit, Find 4,096    |       367.00 |     327.50 |        40.50 |  38.00 |
| WebKit, Find 20,000   |     7,036.50 |   7,776.50 |       111.50 | 138.50 |

[Chromium](matrix-chromium.jsonl.gz) and [WebKit](matrix-webkit.jsonl.gz) each favored indexing alone on 20,000 Find replacements in all eight pairs. The median paired changes were −97% and −98%. Combining the two changes did not always beat indexing alone. There is timing noise even between builds where the affected path never runs, such as plain edits without a Find plugin. The improvement from indexing is large relative to that variation. With current AVL, the median timed buffer call inside Find took 47.05 ms in Chromium and 43 ms in WebKit.

## Why

[PaintedFindRanges](../../../../packages/find/src/plugin.ts) moves untracked matches forward when the viewport changes. It calls [projectDecorationRangeThroughEdits](../../../../packages/editor/src/editor/view/decorationStore.ts) separately for each range. That function copies, sorts and walks the batch on each call. For D decorations and E edits, even an already sorted batch can require D × E endpoint updates and repeated allocations.

In the [original Chromium profile](avl.profile.json.gz), 3,754 of 4,124 samples were in the range projection call tree under `carryElsewhereForward`. With [direct construction](direct.profile.json.gz) it was 3,476 of 3,768. The [profiling run](profile.mjs) used unminified code, a 1 ms sampling interval, and included setup, undo and redo. Sample shares locate a cost. The separately timed four-way comparison tests the effect of removing it.

The prototype sorts once and indexes the projected left and right positions for each edit. A binary search locates the first edit ending at or after an endpoint. A right-biased endpoint follows any chain of touching replacements, while a left-biased endpoint stops at the first one. Overlapping source intervals fall back to the old implementation. This takes O(E log E + D log E) time for ordinary batches and O(E) additional storage. The [differential checks](check.mjs) cover every edit pair and range in a four-unit document with both endpoint biases, coincident insertions, touching ranges and large randomized batches. The experiment only substitutes the Find call site. It needs a production integration review before adoption.

## Check the fallback

The [first Chromium](interactive-cr.jsonl.gz) and [WebKit](interactive-wk.jsonl.gz) comparisons measured plain 20,000-edit batches at 93.7 → 51.6 ms and 82.5 → 52.0 ms. All eight pairs in each engine favored the direct builder. But when an initial single edit forced fallback, the 4,096-edit command was slower in seven pairs on each engine. The counter verified zero direct builds in that case.

The direct build's first two warm-ups do not exercise a large incremental batch. The [Chromium](warm-chromium.jsonl.gz) and [WebKit](warm-webkit.jsonl.gz) follow-ups add three warm-ups of that fallback to every context and include duplicate builds with identical hashes. The fallback gap narrowed in Chromium. In WebKit the paired median was still 47% slower, with the duplicate AVL itself 27% slower and the duplicate direct build 31% slower than the first AVL. This run cannot isolate a steady-state penalty from cold-path and scheduling effects. **Check the first large incremental edit on a previously edited document before shipping a builder.** Do not add warm-up work to the product on the strength of this experiment.

## Reproduce

Build the workspace packages and run the [lab preparation](../REPRODUCE.md). The [harness](entry.mjs) calls `new Editor(host)` and `setText` for the plain path and supplies only the Find plugin for the command path. Each row is `const value = 1` followed by LF. The replacements change `value` to `item`. The edited control changes the case of the first character first. All 672 measured actions check the entire resulting text, undo, redo, bounded selection offsets, batch size and actual builder dispatch. The [runner](run.mjs) serves local bundles through a Playwright route, opens a new page per configuration and closes the browser after the run.

Use the pinned Playwright Chromium and WebKit installations and a fresh output directory. From the lab root, after `bun run extract` and installing workspace dependencies, run the following.

```sh
bun run browser:build
bun run test:projection
bun browser/build.mjs --profile
node browser/profile.mjs
bun browser/build.mjs --indexed
for engine in chromium webkit; do
  bun run test:browser ".gen/initial-$engine.jsonl" "$engine" 8
  bun run test:browser ".gen/matrix-$engine.jsonl" "$engine" 8 --matrix
  bun run test:browser ".gen/warm-$engine.jsonl" "$engine" 8 --warm
done
node browser/audit.mjs
```

All timing trials used a shared Linux i7-14700K, logical CPUs 0, 2, 12 and 14, Chromium 156.0.8078.4 and WebKit 27.2. The first batch uses 256, 1,024, 4,096 and 20,000 replacements. The four-way follow-up focuses on the two larger counts. Each context first exercises 512 plain and 512 Find replacements. Browser clocks have limited resolution and a zero measurement means an interval too short for that clock. The additional two-frame time includes two animation frame callbacks and excludes the subsequent correctness checks. It cannot establish physical presentation latency. Profiles ran separately on CPUs 4, 6, 8 and 10.
