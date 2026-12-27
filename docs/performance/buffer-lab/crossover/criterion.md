# Candidate rule for unseen batches

The first sweep used fixed-width lines. With 4,096 ranges, 128 prior replacements left 385 stored Pieces and the direct builder saved CPU in all eight pairs. At 512 prior replacements it lost in seven pairs. This motivates testing at least eight nonempty ranges per stored Piece with a minimum of 128 ranges. It also avoids relying on the very small absolute differences for 16 and 64 changes.

Use a different distribution for confirmation. Vary line lengths, include Unicode, delete some identifiers, introduce newlines and reverse edit order. Compare clusters of prior changes with scattered prior changes. At 256, 1,024 and 8,192 replacements check that the selected cases save CPU in at least six of eight pairs without a material memory penalty. A failure at the boundary argues for a narrower rule. Treat timings as a screen, not a production promise.

## Confirm a narrower rule

The first screen passed on the x64 VM but missed one case on ARM. For 1,024 replacements after 40 scattered edits the new path used more CPU at the median. Freeze a narrower rule for a different input. Require at least 256 ranges and 16 ranges per stored Piece. Use the repository's original tree.ts, repeated for larger counts. Rename node, piece and order in source order. Include edits that cross existing insertions, deletions and original slices. Test fresh and previously edited files with 256, 1,024, 4,096 and 8,192 replacements. Place the prior cuts inside the upcoming replacements. Require at least six CPU wins in eight pairs on each host in each qualifying case. Report every result. If the narrower rule also misses, prefer a more restricted pristine-source builder until there is stronger evidence.
