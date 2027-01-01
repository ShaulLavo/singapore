# Anchor System

## Semantics

- Anchors are stable references into immutable buffers
- Structurally immutable — never change across edits
- Resolved relative to a snapshot
- Always resolve to a document offset
- Deterministic: given (anchor, snapshot), resolution always produces the same offset and liveness
- May refer to live or deleted text
- Deletion changes liveness, not identity
- Liveness determined at resolution time, not creation time
- Bias (left/right) controls boundary behavior at insertion points
- An anchor may be live in one snapshot and deleted in another (e.g., across undo/redo)
- An anchor belongs to one branch of history. An edit made after undo starts a branch that gives the same buffer ids to its own insertions, so an anchor into inserted text can name other text there. Anchors into the original text hold on every branch

### Why anchors

- Eliminates rebasing at call sites
- Natural fit with piece table's immutable buffer model
- Proven in Zed at scale
- Liveness model gives consumers clear information

### Alternatives evaluated

1. **Explicit rebasing (CodeMirror-style):** Every call site must remember to rebase. Subtle bugs when forgotten.
2. **Interval tree tracking (VS Code-style):** Central maintenance cost and registration overhead.
3. **Offset-only (current state):** Meaningless after any edit.

---

## Creating Anchors

`anchorAt(snapshot, offset, bias)`:

1. **Validate offset.** Must be at a code-point boundary — rejects mid-surrogate-pair offsets.
2. Walk the tree to find the containing Piece.
3. Compute buffer-relative offset: `piece.start + (offset - pieceStartInDocument)`.
4. Return `{ buffer: piece.buffer, offset: bufferRelativeOffset, bias }`, plus `held` when the anchor holds the text on the side opposite its bias (see [Boundary Creation](#boundary-creation)).

Always creates a real anchor. Never returns sentinels. Callers wanting absolute start/end must use `Anchor.MIN` / `Anchor.MAX` explicitly.

Convenience: `anchorBefore` = left bias, `anchorAfter` = right bias.

### Anchor Bias Is Not Caret Affinity

`AnchorBias` (`left`/`right`) controls how a durable storage position resolves when edits insert or
delete text at its boundary. `SelectionAffinity` (`before`/`after`) controls which painted caret a
selection head owns when one logical offset has multiple visual positions. They are orthogonal: an
anchor can resolve to the same offset while the selection affinity changes, and normalization must
not merge affinity-distinct carets merely because their anchors resolve together. See
[Selections & Undo](../editing/selections-and-undo.md#caret-affinity).

**Reference:** Tree walk and buffer structure in `packages/textbuffer/src/pieceTable.ts`. Piece type in `packages/textbuffer/src/pieceTableTypes.ts`.

---

## Deletion and Bias Rules

Resolution produces `ResolvedAnchor`: `{ offset, liveness }`.

- **Live:** exact visible position. Liveness = `live`.
- **Deleted:** gap where text used to be. Liveness = `deleted`.
- **Bias at gap:** Left = left edge, Right = right edge. The gap of a deleted piece reaches, on each side, to the nearest piece whose buffer is no newer than its own: another part of the same insert, or text that was there when it was inserted. Text between arrived later, so bias decides which side of it the anchor takes. An insert deleted whole has no other piece of its own buffer, so the gap is bounded by the older text around it, never by the document's start or end.
- **Where text lands:** an insert goes after the last visible piece ending at its offset, and a replacement's text where its hidden text began. Neither goes between two tombstones, so the side a deleted anchor takes never depends on the tree's shape.
- **Replacement (delete + insert):** delete-first, then insert. Left-biased stays before new text; right-biased stays after.
- **Boundary clamping:** clamps to 0 / document.length at document edges.
- **Deterministic** for a given (anchor, snapshot) pair.
- **Replacement is not a special case.** Fully defined by delete-first + bias.

### Deletion Representation

Deletes preserve anchor-resolvable identity by keeping deleted pieces in the tree as invisible pieces.

- `Piece` gains `visible: boolean`.
- Delete marks the affected visible pieces invisible instead of physically discarding them.
- User-facing document length and offsets use visible length only.
- `subtreeVisibleLength` is the canonical prefix-sum aggregate for document offsets.
- `subtreeLength` remains physical buffer span length for internal traversal/debugging.
- Collaboration can reuse the same visibility model; no separate deleted-span history index exists.

This is required for deleted anchors to resolve deterministically. If deleted pieces were physically removed, the current direct-node reverse-index design would have no snapshot-local place to find the deleted buffer span.

Maintenance compacts each run of adjacent invisible pieces. Tombstones whose deleted anchors resolve alike share one textless **stand-in**, and the reverse index leads their entries to it; every anchor resolves exactly as before. See [tombstone compaction](../storage/e006-tombstone-compaction.md).

### Boundary Creation

When `anchorAt(snapshot, offset, bias)` lands exactly between two visible pieces:

- left bias anchors to the end of the piece on the left
- right bias anchors to the start of the piece on the right
- at document boundaries, real anchors still use real boundary pieces when available. A right-biased anchor at the end holds the visible text before it, and a left-biased one at the start holds the visible text after it. The anchor records that side in `held`. With only deleted text on its bias side, it is live while the held text is. Bias alone decides its offset and its order.
- callers that need absolute document start/end independent of content use `Anchor.MIN` / `Anchor.MAX`

---

## Live Positions

A stored anchor records where text was. After its unit is deleted it skips any newer text beside the gap, even text that was there before the deletion. In `abXYZc`, with XYZ typed after `b`, an anchor before `b` resolves to 1. Once `b` is deleted it resolves to 4.

That is wrong for a caret, a selection or a search scope, because the next keystroke would land in text nobody pointed at. Selections and tracked ranges therefore follow each change as it commits:

1. An endpoint whose unit survives keeps its anchor. Only the unit on its bias side counts, because that side decides the offset.
2. An endpoint whose unit was deleted takes its offset from before the change, maps it through the change, and is anchored again there. The caret above stays at 1.
3. An endpoint at the edge of a replaced range stays at that edge. With `a` selected in `axb`, replacing `x` with `y` leaves only `a` selected. An endpoint inside the replaced range goes before the new text with left bias and after it with right bias. It doesn't pass a second range that touches the first, so endpoints never change their order.
4. A range that is held by its own first and last unit, such as a coloured word, shrinks past the new text when it loses one of them.
5. At its own end of the document, a left endpoint becomes `min` and a right endpoint becomes `max`.
6. When undo, redo or checkout brings back a unit that the endpoint held before, right beside it, its old anchor returns, so a selection reopens around restored text.
7. When history reaches a branch or a document that doesn't share the anchor's buffer ids, the endpoint is mapped by its offset.

Within one document, no endpoint passes text that is there before and after the change. An edit lists exactly what it replaced. A history move may not: a checkout publishes one edit that spans everything between its first and last difference. Endpoints then follow `diffPieceTableUnits`, which compares the two states by where each unit was inserted and gives every separate replacement.

Replacements that touch are one run to that comparison, and an endpoint between them counts as inside the run. So redo can select more than the edit did. In `ab` with `a` selected, replacing both letters one by one in the same batch leaves only the new first letter selected. After undo and redo, both are selected.

A checkout doesn't follow rule 3 for the edges. There an endpoint at the edge of a run goes to the side of its bias, like an endpoint inside the run, unless its old anchor returns. If it stayed, one end of a range could return into restored text while the other end stays in front of that text, and the range would be turned around.

An edit can ask for the opposite with `takesInReplacedText`. The selections that follow it then take in replaced text at their edges. Join Lines does this for its separators.

A reconcile starts another document, and units of two documents can't be compared. When undo, redo or checkout goes past a reconcile, an endpoint in the one published edit keeps its distance from the start of that edit, as far as the new text goes. That keeps a selection from spreading over the edit, but its ends can still pass text that stayed.

History branches reuse buffer ids. Each branch of the append log records where it left its parent, so text from before that point keeps its identity in both.

A plain insertion deletes nothing, so typing does none of this work. An edit with few deletions bisects a set of tracked ranges that is in document order, and only the ranges that touch a deletion move. An edit with many deletions and a history move look at every range. A set is followed until its owner calls `dispose()` or it is garbage collected.

Selections that a caller passes in and selections that history restores are used as they are. Reconciling maps offsets by the same rules. In an authored document it uses character identities instead, and there a caret right before a replaced character goes behind the new one.

A tracked point isn't moved. It reports its deletion, and only undo brings it back.

**Reference:** `livePositions.ts` and `trackedPositions.ts` in `packages/core/src/document/model`, and `followViewSelections` in `packages/core/src/document/viewSession.ts`.

---

## Resolution Architecture

The reverse index is not a second persistent tree keyed by `(buffer, piece.start)` with entries that point at pieces: that design cost twice the sequence tree's write cost. See the [reverse-index cost report](../performance/e039-reverse-index-cost.md). The index works as follows.

### 1. The sequence tree finds original text

The tree is enriched with `subtreeVisibleLength`, the prefix sum for document offsets, with `subtreeOriginalLength`, the same sum over the original buffer's pieces, and with `subtreeMinBuffer`. The original buffer's pieces tile it in document order, so an anchor into original text is found by one descent, with no index entry and no index write when original text is cut.

### 2. A persistent vector finds inserted text

Buffer ids are dense and the newest is always next, so inserted buffers are indexed by a persistent vector with a shared tail: a new buffer is an append that copies nothing on a linear history. A slot holds the order of the buffer's only piece, or a small tree of `start → order` once the buffer is cut. Entries hold no visibility and no length, so tombstoning and typing write nothing. The order leads to the piece by one descent of the sequence tree.

**Why Fenwick rejected:** Flat arrays with no structural-sharing seam — incompatible with persistent snapshots. Also duplicates info already in the tree.

### Resolution flow

1. If sentinel, return immediately.
2. Find the piece: by original offset for the original buffer, by the index's order otherwise. The same descent yields the visible length before it.
3. Live visible piece: that prefix plus the offset within the piece.
4. Invisible piece: return deleted liveness and move the prefix to the gap edge bias selects, skipping newer text by `subtreeMinBuffer`.

---

## Snapshot Consistency

Snapshot = `(root, reverseIndex)` tuple. Both immutable to their holder. Undo/redo = O(1) swap.

| Structure     | Per-edit cost                                                                    | Memory per delta |
| ------------- | -------------------------------------------------------------------------------- | ---------------- |
| Sequence tree | O(log n) nodes (already happening)                                               | ~100 bytes/node  |
| Reverse index | One slot per new buffer; a short path per 16 buffers or per cut of inserted text | one slot         |

**GC safety:** The reverse index holds orders, not nodes, and its tail is shared with newer snapshots of the same history. Dropping a snapshot drops its root and its view of the index. **Invariant:** snapshots must be retained/discarded as complete tuples — never expose roots individually.

### Comparing Anchors

`compareAnchors(snapshot, a, b)` resolves both to offsets. Same offset: left bias < right bias.

---

## Consumer Use

| Consumer                         | Uses anchors?                                            |
| -------------------------------- | -------------------------------------------------------- |
| Selections, tracked ranges       | Yes, and [anchored again](#live-positions) on a deletion |
| Folds, widgets, tracked points   | Yes, as stored                                           |
| Layout                           | No (offsets/Points only)                                 |
| Dense decorations (syntax, lint) | Coarse only (per-line/region, not per token)             |

---

## What Still Needs Validation

- Write-path overhead constant factor and GC pressure under rapid editing
- Deleted resolution against real editing patterns (delete-and-retype, replace, multi-cursor)
- Debug inspector for opaque anchors
- Memory characteristics of thousands of small anchor objects in GC'd runtime
- Whether Zed model translates to JS (ownership semantics, zero-cost abstractions absent)
