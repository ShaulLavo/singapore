# @singapore-editor/textbuffer

## 0.2.14

### Patch Changes

- bc6b78f: Keep collaborators, workers and synced text correct when a change deletes or replaces an emoji next to a similar one.

## 0.2.13

### Patch Changes

- fb70a53: Keep carets, selections and tracked ranges on their own text when text next to them is deleted, so typing and Replace All in a selection no longer reach text that was typed later.

  `EditorTrackedRanges` has a `dispose()` method for the owner that replaces a set of ranges.

## 0.2.12

### Patch Changes

- 8ec0114: Fold the last block after text at the end of the document has been deleted.

## 0.2.11

### Patch Changes

- 3c4731b: Keep distant tree nodes and reverse-index entries shared when repeated edits exhaust the order labels between neighboring pieces.
- 12fdc4c: Reduce work during typing, startup and scrolling in the browser editor. Share unchanged display rows across edits, skip line bodies when computing indentation folds and keep unused syntax providers out of plain builds. Store newline offsets in compact pages for large immutable text.

  Start loading the active syntax provider while building the buffer. Send the bounded opening prefix to the syntax worker before transferring a large document in parts. Complete analysis still uses the full revision.

- ef5bfee: Build the Piece tree once for large batches of replacements and deletions in freshly loaded text.
- 03326fd: Keep cursors in place when repeated edits in a fragmented document exhaust the space between piece orders.

## 0.2.10

### Patch Changes

- 26fca74: Publish `@singapore-editor/textbuffer`'s explicit `./internals` subpath export (introduced in #236) and update dependent packages so npm consumers of `@singapore-editor/core` and `@singapore-editor/collab` resolve `@singapore-editor/textbuffer/internals`.

## 0.2.9

No changes in this release.

## 0.2.8

No changes in this release.

## 0.2.7

### Patch Changes

- [#1078](https://github.com/ShaulLavo/fregat/pull/1078) [`0a40acf`](https://github.com/ShaulLavo/fregat/commit/0a40acfcea619490f086617466b60cff2f6a2dc3) - Keep collaborative undo branches in the editor history graph. Switch branches with one author-selective effect command, restore character-ID selections and jump locations, and persist history against its document and character identities. Continue allocating fresh edit and character IDs when a document reopens, including allocations preserved in rejected history records, and recover local history after rejected commands. Reconstruct restored history viewer change sizes from the live identity-space branch previews.

- [#952](https://github.com/ShaulLavo/fregat/pull/952) [`ed8e3ab`](https://github.com/ShaulLavo/fregat/commit/ed8e3ab264586714b15a2589e7c74cb7af241154) - Add opt-in stable UTF-16 character IDs, author-owned allocation, and atomic structural insert/delete edits that preserve hidden-character order and retained snapshots through text reclamation.

- [#967](https://github.com/ShaulLavo/fregat/pull/967) [`e39fb2f`](https://github.com/ShaulLavo/fregat/commit/e39fb2ff7be76068a4af41fc0907379d630ea619) - Add a persistent textbuffer-backed FugueMax engine with compact identity-run placement, exact remote edits and snapshot replay. Reuse the textbuffer character allocator for optimistic participants. Expose semantic character identity diagnostics for simulator convergence checks. Retain compact insertion/deletion provenance and deduplicated operation states for atomic undo and redo, including hidden overlapping deletions and same-ID revival. Protect undo-reachable payloads during reclamation and reject expired same-ID revival atomically with a clear host outcome.

- [#1010](https://github.com/ShaulLavo/fregat/pull/1010) [`ac0aae9`](https://github.com/ShaulLavo/fregat/commit/ac0aae9fb4fa9c76661c7640a0dbb88ac53871cc) - Index placement ancestry and structural successors so typing and pending replay stay bounded on fragmented histories. Publish effective edits through participant subscriptions and skip shared textbuffer subtrees during snapshot diffs.

  Breaking API changes: participant subscription callbacks now apply `change.edits` to their previous text projection and read metadata from the change. Callers requesting full text use `participant.text()` or `participant.state().text`. Custom engines must implement `changesBetween(snapshot)` with effective `{ from, to, text }` edits.

- [#961](https://github.com/ShaulLavo/fregat/pull/961) [`8604785`](https://github.com/ShaulLavo/fregat/commit/8604785002880294450acc2d86831b7d58bb51ad) - Compare the text buffer with CodeMirror 6 on the existing benchmark workloads, with shared oracle checks, rotated engine order and recorded dependency provenance.

## 0.2.6

No changes in this release.

## 0.2.5

No changes in this release.

## 0.2.3

No changes in this release.

## 0.2.2

No changes in this release.

## 0.2.1

No changes in this release.
