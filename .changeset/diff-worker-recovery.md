---
'@singapore-editor/diff': patch
---

Replace a failed live diff worker after a bounded backoff instead of running every later large diff synchronously on the editor thread. After three failed restarts, large diffs pause until an edit made after a 30 second cooldown starts a fresh worker. Pages that cannot construct a `Worker` still compute diffs synchronously.
