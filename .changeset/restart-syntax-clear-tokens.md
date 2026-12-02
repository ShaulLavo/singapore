---
'@singapore-editor/dom': patch
---

Clear published syntax tokens alongside view tokens during `restartSyntax()` so transitioning an open document to plain syntax cannot resurrect stale tokens on subsequent edits.
