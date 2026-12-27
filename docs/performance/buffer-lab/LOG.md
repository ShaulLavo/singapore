# Singapore buffer investigation

## Before running candidates

Target the persistent plain-text API used for undo. Primary workloads are moving-caret typing with and without retained snapshots, random replacements, eight cursors, repeated crowded gaps, editing actual repository source and reading positions, ranges and live/deleted anchors. Stress cases include typing on a fragmented tree and a single 400k-replacement batch. Compare both incremental history cost and latest-only heap plus external buffers. Count batch latency once. Report CPU, wall, p95/p99 and GC separately. Cross-check finalists on Bun where possible.

First require string, index, tombstone, bias, line and branch agreement. Reject any invalid comparison. Keep production until a candidate has feature parity and a reproducible reason to migrate. For deciding what to develop, seek ≥20% lower CPU or high-percentile latency on common work, or ≥30% less retained fragmented memory without material regressions. Treat ≥15% worse p99 or CPU on common workloads and ≥20% higher history cost as material, flag sub-microsecond effects separately. Look for at least five of six paired differences in one direction and report variability. These are engineering screens, not significance tests. Never average the stress case into typing.

Inputs at 12fdc4c91. Read the storage/anchor documents, ADRs, development instructions, #331 code and all 96 sample records (recomputed typing and bulk medians). Combine #330 and #329 in an isolated generated directory. Use #330 policy unchanged with layout-specific rank, select and rewrite. Keep a full-relabel comparison. Mac on battery. PC shared, taskset 4,6,8,10 through normal runner. No production edits.

## First pass

Built object, JS numeric and Float64 representations. Added a blocked leaf AVL with recursive join, a page-copy ablation, local rank/select repair and full-relabel controls. Passed 2,000 randomized operations per configuration plus branching, crowded gaps, wide paste and UTF-16 checks. PC screen and CPU profiles collected. Float64 fixed capacity was expensive in history. GC took 74 of 237 sampled typing ticks and 464 of 1,774 medium batch ticks on object B+. Added optional incremental coalescing and a separate bottom-up builder for large nonempty sorted ranges on a single original Piece, available to both layouts. Next run the ablations, decide finalists and run the complete workloads.

## Second pass

The 32/16 bottom-up builder reduced median CPU on medium batches for AVL too. Added a guarded 28-byte descriptor for completed bulk leaves with copy-on-write promotion to objects. All 16 configurations passed eight tests each, including #329's exact live-anchor regression and repair across a retained middle. Primary six-pair Node and Bun trials found a consistent multicursor penalty. Added a separate adaptive follow-up that can move a pristine AVL branch to pages, shares production buffer/index modules and tests old siblings. Compare with an equally bulk-built AVL and measure aging over distributed edits with 200 sparse checkpoints.

## Initial screen

All planned comparisons ran. The [report](SCREEN.md) gives the decision and remaining production gates. Additional controls covered the same bulk builder on AVL, an adaptive switch with mixed siblings, an AVL reader sharing one callback, and numeric versus object versus sealed aging. Local repair is the clearest win. Keep AVL as the general choice. Only a workload dominated by persistent fragmentation and reads makes a second layout compelling here. Resume with the scripts in [REPRODUCE.md](REPRODUCE.md). Future work needs a representative editor trace and compatibility through maintenance, character IDs and workers before migration. No branch changes or publication.

The final audit verified 624 process observations in 14 JSONL files plus four CPU profiles. All 18 checksums matched the PC originals. The PC job finished and its private scratch directory was removed. The archived CPU profiles use a generic directory prefix and the JSONL data is compressed. The bundled checksums cover those published files.

## Follow-up questions

The [direct builder](ranked/plan.md) tests whether ranking and reverse-index work, shared by both layouts, explain the original replacement result. The [cutoff](crossover/criterion.md) experiments retain the missed cases. [Recorded sessions](recorded/plan.md) supply an out-of-sample check of ordinary edits. The [maintenance replay](lifecycle/replay.mjs) includes compaction and reclamation. [External controls](controls/README.md) exercise a reduced API. The [decision](README.md) separates the practical recommendation from these comparison points.
