# When to build once

The safe first experiment is intentionally narrow. The [candidate](../ranked/dispatch.mjs) takes only a single visible original Piece, at least 256 validated ranges of positive length, and no authored character IDs. Otherwise it uses the ordinary edit path. That covers a large initial rename, substitution or delete. It excludes ordinary typing, insert-only batches, documents that already contain split Pieces and the second replace-all. This is a recommendation for a production trial. No benchmark here changes the shipped API.

## Sequence of decisions

We used the first results to choose a rule, then tested it on different inputs. The [criteria](criterion.md) kept a failed case from disappearing into an average. The proposed screen required at least six CPU wins out of eight pairs in every qualifying case on each host. It did not demand a particular percentage after measuring the final inputs.

1. [Calibration](thresholds.jsonl.gz) varied the number of regular replacements and existing Pieces on a two-vCPU Linux VM. For 4,096 ranges and 128 prior edits, building once used less CPU in eight pairs. At 512 prior edits it lost in seven. More prior edits did not always have the same effect. Distribution and the gaps where cuts land both matter.
2. The first rule required 128 ranges and at least eight ranges per existing Piece. [Variable-width lines](holdout.mjs) had Unicode, deletions, multiline replacements and both clustered and scattered prior changes. All seven qualifying cases cleared the screen on [Node x64](holdout.jsonl.gz). The [ARM JavaScriptCore run](arm-holdout.jsonl.gz) missed at 1,024 replacements after 40 scattered changes. Median paired CPU increased 6%, and only four pairs improved.
3. The second rule required 256 ranges and at least 16 ranges per Piece. Use the original [tree.ts](../../../../packages/textbuffer/src/tree.ts) at the study revision, repeated until there are enough occurrences of the identifiers `node`, `piece` and `order`. Make the prior cuts **inside** the identifiers that will be replaced. The [Intel](source-intel.jsonl.gz) and [ARM](source-arm.jsonl.gz) runs each cover eight cases. All fresh cases passed, but ARM again missed at 1,024 replacements after earlier edits.

| Replacements | Prior edits | Intel CPU change | Intel wins | ARM CPU change | ARM wins |
| -----------: | ----------: | ---------------: | ---------: | -------------: | -------: |
|          256 |           0 |             −60% |        8/8 |           −60% |      8/8 |
|          256 |           5 |             −62% |        8/8 |           −45% |      8/8 |
|        1,024 |           0 |             −52% |        7/8 |           −32% |      8/8 |
|        1,024 |          21 |             −48% |        8/8 |             0% |      4/8 |
|        4,096 |           0 |             −47% |        8/8 |           −73% |      8/8 |
|        4,096 |          85 |             −55% |        8/8 |           −62% |      8/8 |
|        8,192 |           0 |             −48% |        8/8 |           −75% |      8/8 |
|        8,192 |         170 |             −55% |        8/8 |           −72% |      8/8 |

Each change is the median paired difference in process CPU as a percentage of incremental AVL, rounded to a whole percentage point. The guard protects against a known failure of the broader rule. The saving in the 8,192-range edited case shows what it leaves on the table. No universal threshold follows from these cases.

## Controls

[Setup](prepare.mjs) constructs both starting trees with the exact same incremental code. In the [worker](worker.mjs), each timed call starts from a new lineage and includes validation, sorting, Unicode handling, updates to the append log, the index and the root. Smaller cases average enough independent calls to cover at least 4,096 ranges per process. Setup of a prior edit is outside timing. The final call is measured with its predecessor still alive. Every pair must agree on the final string, relative Piece order, IDs, offsets, lengths, line fields, visibility, reverse lookups and number of Pieces. Orders must be strictly increasing in both.

The condition of a single visible original Piece is the predeclared fallback after a miss on the second rule. The threshold of 256 is the smallest TypeScript workload in the confirmation run. Changes below that count can also be faster. The study does not price maintenance complexity against sub-millisecond wins.
