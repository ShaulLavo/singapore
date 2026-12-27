# Storage measurements

[Decision](README.md) · [Initial screen](SCREEN.md) · [Reproduction](REPRODUCE.md)

## Recorded editing sessions

The experiment replays 452,248 transactions from [Joseph Gentle’s sequential trace collection](https://github.com/josephg/editing-traces/tree/762fa6c51605c88a05ebe5c4b9d4540caca30b97/sequential_traces). The two code traces include refactors and multiple cursors. The longer prose traces help test how a tree ages. Their frequencies say nothing about the distribution of work in Singapore. The [fixtures](recorded/inputs.mjs) stay external. Every run checks the files against pinned hashes.

| Input    | Transactions | Multiple patches | Largest transaction | Final Pieces | Of which hidden |
| -------- | -----------: | ---------------: | ------------------: | -----------: | --------------: |
| Rust     |       36,981 |            1,048 |                  84 |       16,005 |          13,581 |
| Svelte   |       18,335 |              570 |                  68 |        7,434 |           6,983 |
| Markdown |      137,154 |              397 |                  11 |       23,464 |          17,166 |
| LaTeX    |      259,778 |                0 |                   1 |       83,222 |          77,463 |

One [timed call](recorded/worker.mjs) applies a recorded transaction and saves its preceding root in a ring of 200, the default state limit in [history.ts](../../../packages/core/src/document/model/history.ts). This approximates retained versions. The editor can group typing and keep branches. Every run checks the supplied final text, last 200 states, line count, strict order, all indexed Pieces and a sample of old anchors against a linear resolver. The two layouts must agree on every descriptor in document order and both inward-facing endpoint resolutions of every Piece, including deleted ones. No syntax, rendering or storage maintenance runs in this test. The [maintenance experiment](#maintenance) adds two passes.

**Node on x64.** Medians across six fresh processes per cell from the [recorded runs](recorded/sessions.jsonl.gz). Each cell reads AVL / B+ with 16-Piece leaves and fan-out 8 / B+ with 32-Piece leaves and fan-out 16. The wide prototype stores ordinary edits as objects and packs fully built leaves after eligible bulk changes. No recorded transaction had 128 ranges, so none activated a bulk builder.

| Input    |    CPU ms for session | p99 µs per transaction |          Retained MiB |
| -------- | --------------------: | ---------------------: | --------------------: |
| Rust     |       409 / 407 / 405 |  36.43 / 35.99 / 37.28 |    5.60 / 4.54 / 4.26 |
| Svelte   |       245 / 223 / 272 |  41.43 / 36.99 / 41.99 |    2.49 / 1.99 / 1.94 |
| Markdown |       796 / 741 / 766 |  15.08 / 14.24 / 15.43 |   10.45 / 8.91 / 8.57 |
| LaTeX    | 1,701 / 1,432 / 1,418 |  18.49 / 17.89 / 18.73 | 28.21 / 23.05 / 21.53 |

The [runner](recorded/run.mjs) also repeats the identical AVL implementation, includes the guarded AVL and uses a numeric B+ leaf variant. The duplicate AVL's paired CPU medians differed by −9%, −8%, +8% and +4% respectively. In Svelte the duplicate AVL was as fast as the smaller B+ tree. Modest differences between code traces are inconclusive. In LaTeX the wide B+ tree used less CPU in all six pairs, with a median paired saving of 16%. Its p99 did not improve. Numeric leaves saved 22–29% of retained memory but increased paired median CPU for both code traces.

**JavaScriptCore on ARM.** On the [Raspberry Pi replay](recorded/arm.jsonl.gz) the wide B+ tree used 11% more CPU for Rust and 4% more for Svelte by paired median. Rust p99 increased from 180 to 213 µs, Svelte from 171 to 175 µs. Numeric leaves cost 17% and 13% more CPU respectively. Changing both runtime and hardware tests portability. It cannot assign causality to the JS engine.

### Why some labels differ

The first Markdown mismatch occurred at zero-based transaction 4,322. Replacing nine units with one crowded both boundary gaps. AVL and pages encountered the gaps in different orders. Both repaired valid intervals, with different numeric spacing. The final Markdown repair count was 343 for AVL and 336 for the small B+ tree. All 23,464 Pieces agreed on identity, length, visibility, line metadata and relative order. The normal replay still records the full numeric digest for every run.

The [control](recorded/common.mjs) sorts the distinct orders to repair in both engines. This restores equality of the full numeric digest and repair count. The [second set of six pairs](recorded/canonical.jsonl.gz) still favored small B+ in session CPU for both prose histories. The median paired changes were −12% and −15%. This control changes scheduling of repairs only in isolated copies.

## Direct construction

A multi-range replacement can visit the tree once per edit, exhaust many gaps, then relabel and update the reverse index. The [first bottom-up builder](bulk.mjs) saved repeated tree descents but still paid for provisional orders. The [direct builder](ranked/batch.mjs) bypasses those temporary labels.

1. Validate, sort and repair Unicode boundaries as usual.
2. Append inserted text from right to left, preserving the sequence of buffer identities. The identity order matters to deleted anchors.
3. Walk the old Pieces and sorted ranges from left to right. Emit visible and hidden slices in final order. Keep earlier tombstones. Give each emitted Piece its final rank times the usual order step.
4. Carry over the first key of each existing inserted slice. Add the later cuts, move affected reverse entries and stand-ins, then build the balanced root once.

For P old Pieces, E replacements and K output Pieces this visits O(P + E + K) rows and ranges after sorting. It additionally pays for line queries, text appends, allocation and index updates. It needs temporary buffers proportional to the output. A rebuild discards structural sharing with the previous root even when text buffers are shared. The guard is important for this reason.

**Node, Intel Core i7-14700K.** The [construction run](ranked/construction.jsonl.gz) has six alternating positions per variant. The existing AVL includes the precision and local repair changes. The other two layouts use the same direct construction algorithm. All times are wall milliseconds per batch, median of six.

| Case                                  | Existing AVL | Direct AVL | Direct B+ | Retained MiB, existing / direct AVL / direct B+ |
| ------------------------------------- | -----------: | ---------: | --------: | ----------------------------------------------: |
| 512 replacements in 8 Mi UTF-16 units |         6.06 |       2.76 |      2.54 |                              8.46 / 8.44 / 8.25 |
| 20k replacements in 40k units         |       162.91 |      81.11 |     65.72 |                            12.74 / 11.76 / 3.48 |
| 20k after 1,000 other replacements    |       116.94 |      66.78 |     64.29 |                            13.51 / 12.64 / 3.75 |
| Replace the 20k results again         |        80.68 |      98.17 |     75.38 |                            23.47 / 27.20 / 7.71 |
| 400k replacements in 800k units       |        2,821 |      1,084 |       954 |                         251.18 / 233.12 / 65.87 |

All six large comparisons favored both direct builders in CPU and wall time against existing AVL. Compared with direct AVL itself, direct B+ used 15% less CPU by paired median and reduced retained storage by 72%. Its wall time was lower in five of six pairs. At 400k, process peak RSS through the measured call was 669 / 427 / 366 MiB. This is a process high-water mark including fixtures and warm-up. Neither the peak nor post-GC retention is an allocation count.

The [ARM run](ranked/arm-batch.jsonl.gz) independently found 57% less CPU in fresh 20k replacements for direct AVL, 36% less after 1,000 edits and only 4% less on the second replacement. Direct B+ cost 7% more CPU in the second replacement than regular AVL. Replacing everything twice is a different workload from the first replacement.

### Compact binary nodes and reads

The [compact AVL](ranked/slab.mjs) preserves stable child object identities while storing ten numeric fields per row in groups of 128. A rank recovers the order. A write copies the touched nodes to regular AVL nodes. It falls back to ordinary nodes for unsupported lengths, IDs and stand-ins. At 400k replacements this variant kept 134.21 MiB versus 233.12 for direct AVL and 65.87 for direct B+. Its ordinary recursive range traversal was slower than the production reader.

For 12,000 random 128-unit reads after 20k replacements, [direct B+ used less CPU in all eight pairs](ranked/continued.jsonl.gz) than direct AVL. Median paired saving was 74%. After 5,000 scattered edits with 200 checkpoints, their editing CPU split four pairs each way. B+ still saved 27% of retained memory against direct AVL. These runs used separate setups for reading and editing.

A [second reader](scans/rows.mjs) scans contiguous compact AVL rows directly when a subtree fits in one slab. It can skip per-Piece decoding. In [six trials on the x64 VM](scans/scans.jsonl.gz), 5,000 dense range reads took a median 211 / 130 / 132 CPU ms for existing AVL, compact AVL with direct scanning and direct B+. After 5,000 scattered edits those figures were 291 / 238 / 168 ms. Edited paths no longer have contiguous rows.

The [windowed control](../../../packages/core/src/text/textWindows.ts) started with an empty reader per timed run and the whole 40,000-unit text fit inside its four 16,384-unit slots. The same 5,000 requests took 25 / 15 / 17 CPU ms. A cached scan does not predict cold reads after edits. For the Rust trace, 5,000 random reads from the final snapshot took 29 / 34 / 25 ms. Actual callers determine how much the dense advantage matters.

## Maintenance

The [lifecycle replay](lifecycle/replay.mjs) pauses after 70% of the transactions and again at the end. It compacts only the latest version, then reclaims storage across it and the prior 200 roots. These fixed checkpoints make work comparable. Singapore normally debounces maintenance, splits it into slices and can cancel passes. Replay CPU includes both full passes. It excludes verification, deliberate GC for memory measurement and application work.

The [paged adapter](lifecycle/prepare.mjs) uses the production tombstone planner, group verification, redirect logic and publication checks. Its [rebuild](lifecycle/rebuild.mjs) constructs compact pages from surviving Pieces if at least one run changed. Binary AVL can preserve untouched paths. Reclamation visits the shared page graph and marks the live ranges. All configurations must agree on compaction results, reclaimed units and both endpoint resolutions for every real Piece before and after each pass. The [tests](lifecycle/check.mjs) also cover branches, re-edits, stand-ins and competing passes.

[Results](lifecycle/maintenance.jsonl.gz) are medians of six processes on the shared Intel host. For the two recorded code histories, the wide page layout saved 15–16% retained memory. Paired median CPU changed +6% in Rust and −5% in Svelte. Duplicate AVL timing noise precludes an overall speed claim.

| Case                                     | Existing AVL CPU ms | Direct AVL CPU ms | Direct B+ CPU ms | Retained MiB, existing / direct AVL / direct B+ |
| ---------------------------------------- | ------------------: | ----------------: | ---------------: | ----------------------------------------------: |
| 20k replacements then 5k scattered edits |               1,082 |               805 |              948 |                           25.40 / 24.34 / 15.53 |

Here the direct B+ pass used a median 304 CPU ms on compaction alone, against 162 for direct AVL. Only 157 tombstones disappeared over both passes. Repacking a whole tree to remove a few rows is expensive. The page adapter still lacks full production integration, including authored character IDs, all walker and diff paths, and the editor's cancellation behavior.

## Interpreting the numbers

CPU is process user plus system time, so it can exceed elapsed time. Quantiles use nearest rank within each process before taking a median across processes. Paired percentages use the median of within-trial ratios. Retained memory is post-GC V8 heap plus ArrayBuffers relative to an already loaded fixture. The preceding root remains live in the direct construction test. Small or negative deltas do not support percentage claims.

The recorded x64 sessions, common-order control, read follow-up and first two threshold studies used Node 26.12.0 on one pinned vCPU of a two-vCPU Linux Xeon VM. The Intel i7-14700K used Node 26.12.0 on four pinned logical CPUs, 0, 2, 12 and 14. Other jobs shared this host, including some overlapping trials. The Raspberry Pi 4 used Bun 1.4.4 on one Cortex-A72 core. The Pi was shared. Compare within a block and host only. These timings cover the buffer only. Browser presentation includes further work.
