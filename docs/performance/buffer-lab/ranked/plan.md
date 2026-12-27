# Dense replacement experiment

Compare equal construction algorithms across tree layouts. The AVL control here includes the two order fixes, without any batch optimization. A second AVL and a compact B+ control keep the original bottom-up builder. Three variants assign final orders while emitting descriptors. They use an ordinary AVL, the same B+ leaves, or an AVL backed by groups of 128 read-only rows with stable object identities.

Require agreement on text, Piece identities and relative order, liveness, line summaries, old roots and reverse-index lookup. Compare edits and subsequent reads independently. The initial decision rules in the research log apply. Favor lower work on edited and fresh documents, avoiding material regressions in lookup and retained history. A win only on a pristine dense batch warrants a specialized algorithm at most. Do not use a mean of unrelated scenarios.

The probe uses validated nonempty replacements and deletions, at least 128 ranges and at most four stored Pieces per range. These are test guardrails to keep whole-document reconstruction off the routine edit path. They do not establish a production threshold. The unmodified engine handles other inputs including documents with authored character identities.
