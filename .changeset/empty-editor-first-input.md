---
'@singapore-editor/dom': patch
'@singapore-editor/singapore': patch
'@singapore-editor/solid': patch
---

Empty editors and composers accept the first keystroke, paste or IME commit without an initial `setText('')` call. You can undo that edit. Syntax and language services receive the first real text when it arrives.

Calling `clear()` returns to an empty input. Clearing or replacing the document cancels pending drags and composition edits. Calling `detachSession()` leaves the last snapshot in place with editing disabled. Solid restores the document before applying the selection on remount.
