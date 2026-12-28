---
'@singapore-editor/dom': patch
'@singapore-editor/singapore': patch
'@singapore-editor/react': patch
'@singapore-editor/solid': patch
---

Empty editors and composers accept the first keystroke, paste or IME commit without an initial `setText('')` call. You can undo that edit. Syntax and language services receive the first real text when it arrives.

Registering an edit author explicitly opens the buffer it owns. The first controlled value and later typing keep that registration until the document is replaced.

Calling `clear()` returns to an empty input. Clearing or replacing the document cancels pending drags and composition edits. Calling `detachSession()` leaves the last snapshot in place with editing disabled. Solid restores the document before applying the selection on remount.

React and Solid wait for a pending document before applying controlled selections. Each new document receives its own selection even when the offsets match the previous document. Controlled text updates also move the painted caret to its new offset without disturbing a selection elsewhere on the page.

Solid applies settings before a new document and its selection, regardless of the order of updates in a batch. Browser-only document accessors stay lazy during server rendering. Both bindings apply the latest pending controls after a composition completes.

Replacing a document cancels any selection waiting for that composition. Rendering the same range again leaves the new caret alone, including when a subscription creates a fresh object. To select the same range explicitly, call `editor.setSelection(anchor, head)`.
