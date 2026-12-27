# Choosing a text buffer for Singapore

**Keep the persistent AVL Piece tree for interactive editing. Try a different batch algorithm before replacing it.** For a large rename in a freshly loaded file, one pass can assign final Piece orders and build a balanced root. This recovers most of the observed time saving without introducing another storage model. Compact B+ pages remain the strongest alternative for documents that stay heavily fragmented and mostly serve reads.

This is a benchmark and research package. Production code, exports and the one-line editor API are unchanged.

| Workload                                                           | What the evidence favors                                            | Why                                                                                                                                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Editing source with retained history, anchors and multiple cursors | Existing AVL with the two order fixes                               | Recorded code sessions showed no repeatable large CPU win for pages across runtimes. Wide B+ cost about 40% more CPU in random eight-cursor batches on both engines. |
| Many replacements in one original Piece                            | Direct AVL construction                                             | For 400,000 replacements, median elapsed time fell from 2.82 s to 1.08 s. The guarded trial reuses the current readers, indexes and maintenance code.                |
| Long-lived, densely fragmented read-heavy documents                | Compact B+                                                          | With the same direct construction, B+ took 0.95 s and kept 66 MiB versus AVL's 233 MiB. It was faster on all eight dense range-read pairs.                           |
| Editing after bulk changes                                         | Keep the current representation unless a trace justifies conversion | After 5,000 scattered edits, pages still saved memory. Repacking on maintenance and retaining both old and new roots consumed part of the saving.                    |

## What matters in the editor

In the [running editor](commands/README.md), a 17,664-range edit took 142 ms with the two order fixes, 107 ms with one-pass AVL and 129 ms with one-pass B+. The full editor and the minimal editor request very different amounts of work from the same buffer. The command study recorded 3,262 commands and 6.47 million calls to the buffer and its walkers.

The [Find command](browser/README.md) exposed a larger problem. At 20,000 matches the plugin projected each off-screen highlight through the entire edit list. Indexing the batch once while keeping AVL reduced median synchronous Replace All time from 3,862 to 121 ms in Chromium and 7,037 to 112 ms in WebKit. Both engines favored this change in every pair. For this command, fix range projection first. All four browser configurations verified text, undo and redo.

## Why the first result changed

The [first prototype](../packed-piece-bplus.md) copied a page for every edit inside a batch. It used a packed typed array even for tiny leaves. The [next round](SCREEN.md) reused pages within the active edit epoch, tried several widths and representations, compared a blocked AVL, and separated the cost of relabelling from balancing. Reusing pages cut a 20,000-replacement workload from 91,193 page clones to one. It also left room to improve the algorithm both designs shared.

The [matched builder](RESULTS.md#direct-construction) removed temporary order allocation and a second labelling pass. On 400,000 replacements the gap between median elapsed times of existing and direct AVL was **1.74 s**. Switching from direct AVL to direct B+ saved another **0.13 s**. The larger remaining difference was memory. These are within-run comparisons on one shared Node host. One batch is one user operation, and even the fastest result can still stall an interactive view.

## Which changes should reach production?

1. Preserve strict floating-point order checks and local relabelling. Both are present in the AVL baseline here. Local repair reduced the time for repeated same-position inserts from 700 to 36 µs at p99 in the [policy control](SCREEN.md#what-changed-the-verdict).
2. Start with [the conservative dispatch](ranked/dispatch.mjs) for at least 256 replacements or deletions on a single visible original Piece without authored character IDs. Keep normal insertion, mixed and previously edited cases on their current paths. This threshold marks the lower end of the confirmation trial. Check the [cold incremental fallback](browser/README.md#check-the-fallback) on already-edited documents before shipping.
3. Require a workload where the space or read saving justifies a second representation before switching to B+. The experimental maintenance adapter can compact and reclaim storage. Authored identity operations, all readers, cancellation and full integration remain engineering work. Per-batch page reuse, smaller leaves and a compact binary variant were tested.

CodeMirror's immutable Text model is a serious speed reference. In the [latest-text comparison](controls/README.md), it used less CPU in every Rust, Markdown and LaTeX pair. A [three-character counterexample](controls/README.md#why-an-offset-bias-and-deletion-flag-are-insufficient) shows why changing the position model to ordinary change mapping loses information. A replacement must also account for that additional state.

Both broader dispatch rules missed the [predeclared screen](crossover/RESULTS.md) on ARM. On the TypeScript confirmation cases, direct AVL used less CPU in **63 of 64** fresh-file pairs across the Intel and ARM machines. For the previously edited 1,024-range case, the ARM result split four pairs each way. Keep that counterexample when revisiting eligibility. No transaction in the recorded histories reached 256 patches. Bulk speedups cannot be credited to ordinary typing.

## What to read

- [Editor traffic and crossover](commands/README.md) compares full and minimal editor actions, real maintenance and a fragmented core under increasing read pressure.
- [Find and the buffer](browser/README.md) isolates batch construction from the work of moving highlights.
- [Recorded sessions, direct construction, reads and maintenance](RESULTS.md) covers four recorded histories, old snapshots, endpoint checks and the cost of compaction.
- [Thresholds and failure cases](crossover/RESULTS.md) records the initial selection, two independent checks and the narrower fallback.
- [Latest-text comparisons](controls/README.md) use CodeMirror Text and the standalone Microsoft piece tree to check what a smaller editing contract can buy.
- [Screening and profiling](SCREEN.md) compares layouts, packing, page reuse, branching, history, GC and the effect of repeated edits.
- [Reproduction and audit](REPRODUCE.md) describes source pins, run commands, external data, checks and limitations. [The original criteria](LOG.md) give editing and tail latency priority over a single stress result.

The decision is conditional on Singapore's requirements. A cold document can be one Piece even when it contains hundreds of megabytes. A small file after repeated replacement can have hundreds of thousands of Pieces. A file-size switch would conflate the two. No benchmark establishes a universally optimal representation.
