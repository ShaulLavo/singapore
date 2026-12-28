# Fixed-row benchmark control

This is the fixed-row renderer measured in the [December benchmark](../../../../docs/performance/modular-editor-2026-12-26/README.md).
The comparison harness imports the source directly and includes it in its
[build fingerprint](../../../../bench/compare/provenance.mjs). The associated
`fixedRows*.browser.test.ts` cases keep its input and layout assumptions reproducible.

The production packages expose one [Editor](../../src/editor/Editor.ts). Keep this
control outside their source and export maps. Add product features and regressions
to the production editor. See the [migration guide](../../../../docs/base-editor.md).
