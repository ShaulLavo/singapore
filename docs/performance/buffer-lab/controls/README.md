# Latest-text controls

[Back to the decision](../README.md)

**CodeMirror deserves attention if a caller only needs the latest text.** In this test its document model used less CPU than the regular Singapore AVL on the Rust and both prose traces in all six pairs. The pinned mutable Microsoft buffer led the Svelte CPU comparison. Singapore had no consistent raw speed lead over the other designs.

All cells are medians of six Node processes on the same Intel host, in milliseconds of CPU for every original transaction in one history. The [raw trials](reference.jsonl.gz) include wall time, p99, memory and a separate final-read measurement. A second run of the same AVL measures noise.

| Trace    | Singapore AVL | Repeat AVL | Transient AVL | Wide B+ | CodeMirror Text | Microsoft piece tree |
| -------- | ------------: | ---------: | ------------: | ------: | --------------: | -------------------: |
| Rust     |           184 |        178 |           152 |     175 |             133 |                  339 |
| Svelte   |           104 |        112 |            99 |     111 |              93 |                   58 |
| Markdown |           354 |        348 |           297 |     313 |             254 |                  348 |
| LaTeX    |           666 |        637 |           561 |     667 |             398 |                  478 |

The [driver](worker.mjs) calls the [repository adapters](../../../../packages/textbuffer/bench/adapters.mjs) for Singapore, `@codemirror/state` 6.7.6 and the [pinned standalone Microsoft buffer](../../../../packages/textbuffer/bench/upstream.json). The wide B+ uses the same experiment as the [recorded benchmark](../RESULTS.md#recorded-editing-sessions). Regular Singapore edits always return persistent snapshots. The transient variant may consume each unretained predecessor. CodeMirror Text is immutable. The mutable piece tree supports a different snapshot model. None of the adapters retain undo history here. There is no rendering, language service, editor state or scheduled maintenance.

Every run must produce the published final text and line count. The trace lists operations from right to left, including multiple insertions at one position. Passing this order straight to CodeMirror's ChangeSet produced a different Rust result. The first differing group at zero-based transaction 33,179 contained two insertions at 2,092. Reversing each multi-patch group for ChangeSet put the two strings in final document order. That conversion is timed. The original attempt was discarded. Each measured process checks 2,500 final range reads and position queries against the final string. The six variants rotate through the six launch positions.

The results include the costs of different APIs and guarantees. Only the Singapore layouts here preserve hidden identities and maintain the reverse index. The comparison cannot assign the speed difference to any one of those features. It does show why it would be misleading to claim that AVL is the fastest possible text container.

## Why an offset, bias and deletion flag are insufficient

The [executable counterexample](deletion.mjs) starts at `abc`. Create the left-biased anchor at offset 2, immediately after `b`. Take two histories.

| Step                   | Delete `ab` together | Delete `b`, then `a` |
| ---------------------- | -------------------- | -------------------- |
| Remaining text         | `c`                  | `c`                  |
| Before insertion       | 0, deleted, left     | 0, deleted, left     |
| Insert `X` at offset 0 | `Xc`                 | `Xc`                 |
| Required anchor result | **0, deleted**       | **1, deleted**       |

In the second history a separate tombstone for `a` stops the scan to the left of `b`. In the first history `ab` is a single hidden Piece. Its left edge reaches back across the new insertion. [Anchor gap semantics](../../../positions/anchors.md) explain why both answers are intentional.

The test verifies these results against production AVL, direct AVL and the adapted B+ tree, both before and after compaction. A direct mapping using [CodeMirror's change description](https://codemirror.net/6/docs/ref/#state.ChangeDesc.mapPos), negative association and `TrackBefore` to keep a sticky deletion flag gives zero for both histories. More generally, any updater given only the identical visible text, offset, bias, liveness and same next edit has identical inputs. It cannot produce two different answers. An alternative needs extra history or equivalent metadata. This example establishes the need for that information while leaving the representation open.
