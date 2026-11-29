# E056 Phase 0 export and compatibility gate

This record fixes the package boundaries for the headless and DOM extraction
milestone in [E056](e056-platform-agnostic-core.md). Native Strict DOM
qualification and consumer migrations have their own gates.

The paired baseline records the frozen package build, the Chromium controls,
and the Singapore and Fregat document and WorkspaceEdit tests.
[Paired baseline](phase-0/e056-paired-baseline.md)

## Import census

The [census](e056-phase-0-census.json) records the pinned Git trees for
Singapore, Workbench, Sprockt and Fregat. It records the import form and the
ownership of each dependency separately. The ownership categories are
document, behavior, rendering, execution, application and tooling.

Run the census from Singapore with readable clones of the four repositories.
Use the revisions in the JSON for reproducible results. Add `--locations` for
the path, line and ownership of each match. The script reads committed Git
trees, so it also works with shared clones checked out on other branches.

```sh
bun scripts/ci/e056-import-census.ts \
  singapore . <singapore-revision> \
  workbench /work/projects/workbench <workbench-revision> \
  sprockt /work/projects/sprockt <sprockt-revision> \
  fregat /work/projects/platform <fregat-revision>
```

The census covers tracked TypeScript, JavaScript, CSS, markup, JSON and YAML.
Each entry reports its target owners and counts the roles of its callers.
Tests, scripts and manifests are tooling callers, even when their target owns
rendering or execution. For mixed entries, the census classifies the named
members each caller imports. An alias keeps the exported name for that
lookup. A statement can have several roles when it uses several kinds of
API. Unclassified members, namespaces and references are marked unresolved.
The built-entry census expands this ledger into declaration and runtime
dependencies for every imported package subpath.

Fregat's production editor factory imports logging as application wiring.
Its worker fixture uses the logger as tooling. Fregat's client-core patch
adapter imports diff data and patch behavior from the mixed diff root.
[Editor factory](https://github.com/ShaulLavo/fregat/blob/f7eaf295c4b34955d8fd108764ee927bec951b7d/apps/web/src/features/editor/utils/plugins.ts#L1-L16) · [Patch adapter](https://github.com/ShaulLavo/fregat/blob/f7eaf295c4b34955d8fd108764ee927bec951b7d/packages/client-core/src/git/diff-files.ts#L1-L8)

| Consumer           | Imports and behavior to carry forward                                                                                                                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Singapore          | Feature code consumes the document, syntax, rendering and extension entries separately. Parser and highlighter workers consume the worker reader and operation definitions. Package builds, release smokes, the site, examples and tests also resolve the old entries. |
| Workbench          | Its editor mounts browser views over buffers and sessions, builds reusable language and UI plugins, and supplies both split diff panes. Type-only extension and rendering imports still depend on the DOM declarations.                                                |
| Sprockt            | The workbench integration supplies a theme, editor and LSP plugins and document options. The browser entry points take over its direct editor and find stylesheet imports in Phase 3.                                                                                  |
| Fregat web         | Shared document owners and WorkspaceEdit use the document and lease API. Editor, diff, outline, search and composer use DOM features. Paint replay, prepared-open tags, own keymap, effective theme and both-pane LSP mapping require their own migration checks.      |
| Fregat TUI         | The LSP client uses a host-owned WebSocket. The client, diff projections and highlighting tokens run without CSS or a mounted editor.                                                                                                                                  |
| Fregat client-core | Patch parsing, editor command metadata and syntax language types run without an editor view.                                                                                                                                                                           |
| Fregat server      | The TypeScript language server test imports three capability helpers from the LSP root. All three stay at the root.                                                                                                                                                    |

The host inventory records downstream selectors, source owners, and the
dependencies found by tracing the frozen declarations and Node entry points.
It includes consumers that use the browser host through CSS or through
another package. [Host dependencies](e056-host-boundaries.md)

## Target export map

| Package                           | Entry                                                                     | Ownership and runtime                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@singapore-editor/core`          | `.`                                                                       | Portable document sessions, view state, commands, language configuration, theme and syntax contracts, token packing and capture mapping.                    |
|                                   | `./internals`                                                             | Portable low-level mutation leases, transaction sequence and receipt operations, and document analysis worker contracts.                                    |
| `@singapore-editor/dom`           | `.`                                                                       | Browser Editor, view plugin and feature contracts, input, geometry, virtualization, CSS, paint snapshots, secondary views and scoped browser contributions. |
|                                   | `./logging/evlog`                                                         | Opt-in evlog adapter for DOM editor logging.                                                                                                                |
| `@singapore-editor/diff`          | `.`                                                                       | Portable parser, diff files, projections, regions and explicit disposable projection controller.                                                            |
|                                   | `./editor`                                                                | Browser diff feature, companion pane ownership and CSS.                                                                                                     |
| `@singapore-editor/lsp`           | `.`                                                                       | Portable LSP protocol, positions, URI helpers, workspace and transport-agnostic client. Cancellation uses `PortableAbortSignal`.                            |
|                                   | `./websocket`, `./worker`, `./stdio`                                      | Runtime-specific transports. Stdio can use stream types. Browser/worker handles stay in their respective adapters.                                          |
|                                   | `./editor`                                                                | Browser LSP integration, presentation, commands and CSS.                                                                                                    |
| `@singapore-editor/collaboration` | `.`                                                                       | Portable session, document, merge review and presence data.                                                                                                 |
|                                   | `./transports`                                                            | Transport routing, in-memory transport and WebSocket signaling. WebSocket options use `PortableAbortSignal`.                                                |
|                                   | `./editor`, `./browser-transports`                                        | Browser bindings and presence CSS in the editor entry. WebRTC and BroadcastChannel in the browser transport entry.                                          |
|                                   | `./server`                                                                | Existing Bun-only signaling broker, isolated from both portable entries.                                                                                    |
| `@singapore-editor/singapore`     | `.`, `./code`, `./markdown`, `./composer`, `./diff`, `./react`, `./solid` | Browser editor, persona kits and framework bindings. The unscoped `singapore` name is already registered on npm.                                            |

`textbuffer` and `collab` keep their entry points. The core `./document`,
`./syntax` and portable parts of `./keymap` and `./rendering` move to the
core root. Piece-table inspection uses `textbuffer/debug`. Browser keymap
activation, extension contexts, CSS theme application, secondary views,
and paint belong to DOM. The old worker operation factories currently pull
in syntax-controller installation. Keep worker operations and readers
portable. The DOM host supplies the typed analysis implementation explicitly.

The LSP consolidation folds `./positions` and `./types` into the LSP root,
portable helpers from `lsp-plugin` into the LSP root, transport construction
into the appropriate transport entry and the mounted API into `./editor`.
On a plain editor, the LSP binding receives the URI as an option. In a
document-backed editor, document metadata can supply it.

Browser entry points own their styling. Remove separate CSS exports.
Combine line and fold gutters at one browser entry with independent
tree-shakeable implementations. Standard bundlers load browser CSS. An SSR
host needs CSS-aware bundling or a client-only import for browser entries.

The umbrella installs framework adapters with optional framework peers.
Its Markdown kit installs the Markdown grammar. Its code grammar catalog and
TypeScript language server remain separately installed. A plain composer
bundle excludes the Markdown grammar and code and diff features.

## Enforced checks

`bun run check:headless` runs after the package build. TypeScript checks the
built public declarations with `lib: ["ES2024"]`, `types: []`, and
`skipLibCheck: false`. Plain Node and Bun run the same imports and exercise
text snapshots and a collaboration acknowledgement without a DOM.

Phase 0 probes the already-portable textbuffer and collab packages. Each
Phase 1 boundary change extends the probe to its newly portable entries.
Core cannot depend on DOM. The packed parser worker, clean installed
packages and production Vite builds provide separate checks for runtime
resolution, CSS, workers and assets.
