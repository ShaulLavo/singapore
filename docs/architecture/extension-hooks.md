# Extension hooks: the contract map

Both browser package roots expose the same plugin contract. Start with the
[browser editor guide](../base-editor.md) for setup and plugin groups.

This page records what the code does today, read from the `packages/editor` source. Every public type named here is exported from `@singapore-editor/dom`
unless the row says otherwise.

## Scopes

When the host opens nonempty text with a language, the selected syntax provider
can start loading assets in `prepareLanguage(languageId, filename)` before
Singapore indexes the text. This optional hook accepts no document text.
The editor does not wait for it. A structural operation still owns analysis,
error reporting and publication. A provider can ignore the hint entirely.

| Scope          | Created by                                                | Lives until                                                                             |
| -------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Plugin object  | The host supplies a request to `plugins` or `editor.add`. | The host drops it. One request can serve several views.                                 |
| Plugin install | One per `Editor` for each active definition.              | The final owner removes it with `update`, `replace` or `dispose`, or the editor closes. |
| Contribution   | The editor, once per editor per registered provider       | Provider disposal, plugin deactivation, a thrown update, or editor disposal.            |
| Document       | `openDocument`, `attachSession`, `setText`                | The next document or `clear()`. Contributions survive it.                               |
| Demand plugin  | A language-feature token with a factory loader            | The last provider for that token leaves or the editor is disposed.                      |

Every registry a contribution reaches is per editor: the plugin host
([Editor.ts:502](../../packages/editor/src/editor/Editor.ts)), language features
([Editor.ts:316](../../packages/editor/src/editor/Editor.ts)), decorations
([Editor.ts:370](../../packages/editor/src/editor/Editor.ts)), commands, and keymap context keys.
Two views of one document share an `EditorTextBuffer` (text and undo) through separate
`createEditorViewSession` sessions, so selections stay per view. There
is no document-scoped contribution.

Plugins loaded on demand share ownership with direct requests and dependencies.
The editor acquires declared read-only holds before setup, releases outgoing
capabilities before retained option watchers run, and removes consumers before
their dependencies. If a `definePlugin` input watcher fails after setup, the editor
releases its installation and reports `PLUGIN_FAILED` for the update. Change the
options or remove and add the request to retry.

The following rules apply to registrations in each view.

- `activate` runs once per editor for the same plugin object. State belongs in `activate` or in a
  contribution, never in the factory closure (`createBracketMatchPlugin` and
  `createMergeConflictPlugin` keep their controller in `activate`).
- Each plugin gets its own context. A registration made inside `install` or `activate` is unwound
  with that phase; one made later, from a promise or timer, belongs to the plugin's current lifetime
  (released on deactivation while active, on removal while installed) and one made after the plugin
  is gone is undone at once ([plugins.ts ownRegistration](../../packages/editor/src/plugins.ts)).
- Plugins in one view can call `acquireViewResource` with the same factory to share an instance.
  The factory's context owns its registrations until the last lease is released. The plugin host
  releases a plugin's leases on deactivation or removal.
- Whatever a contribution registers through its context, at creation or later, including
  `onDidType` and keymap context keys, is released when the contribution goes, whether or not its
  own `dispose` remembers it ([Editor.ts createContributionSafely](../../packages/editor/src/editor/Editor.ts)).
- Asynchronous results carry their own freshness check. `snapshot.textVersion` increases on every
  rendered text change and every document swap in one editor, so an A-to-B-to-A swap never repeats a
  version. Edit-side contexts expose `getDocumentSyncPoint()` for the same purpose.

## Inventory

Status values are stability labels: **supported** (exported and used; changes follow the usual
review), **experimental** (exported, may change without notice), **internal** (exists, not
exported), **host** (the host's API, not a plugin hook), **gap** (not available),
**unsupported** (deliberately absent).

### Document edits

| Hook                                                    | Scope, phase, rights                                                                 | Order, cancel, dispose                                       | Consumer            | Status    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ------------------- | --------- |
| `EditorEditContributionContext.applyEdits`              | Per editor. Any time. One batch against the current snapshot, one undo entry.        | Rejected when not editable. One optional result selection.   | find, lsp/editor    | supported |
| `startSnippetSession`                                   | Per editor, edit context.                                                            | Ends on the snippet's own exit rules.                        | lsp/editor          | supported |
| `materializeFullText`, `getTextSnapshot`                | Per editor, edit and decoration contexts. `TextReadSnapshot` reads rows and windows. | Full text is O(n) and gated by `check:full-text`.            | diff                | supported |
| `getDocumentSyncPoint`, `changesSinceDocumentSyncPoint` | Per editor. Recovers every edit since a point.                                       | Returns null across a gap or segment change.                 | diff, lsp           | supported |
| `Editor.edit`, `setText`, `syncText`                    | Host.                                                                                | `setText(text, { tokens })` paints atomically.               | Platform            | host      |
| Edit from a view contribution                           | A view contribution has no `applyEdits`. Features bridge through a closure.          | Creation order between contribution kinds is not guaranteed. | find, bracket match | gap       |

### Selections

| Hook                                               | Scope, phase, rights                                   | Order, cancel, dispose                             | Consumer                          | Status    |
| -------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------- | --------------------------------- | --------- |
| `getSelections`                                    | Edit contribution context. Resolved offsets.           | Current at call time.                              | find, lsp/editor, merge conflicts | supported |
| `setSelection`, `setSelections`                    | View context. Reveal options.                          | Runs in an editor operation.                       | find, lsp, diff                   | supported |
| `snapshot.selections` with update kind `selection` | View contributions.                                    | Every view contribution is visited for every kind. | bracket match, occurrences        | supported |
| `EditorSelectionRangeProvider`                     | Per editor. Asked on every expand; union of providers. | No invalidation event: read fresh.                 | tree-sitter                       | supported |
| `trackRanges`, `trackPoint`                        | View context. Anchors that follow edits.               | Live until dropped; no disposal needed.            | find                              | supported |

### Commands

| Hook                                               | Scope, phase, rights                                                         | Order, cancel, dispose                                                                 | Consumer                        | Status    |
| -------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------- | --------- |
| `EditorCommandContributionContext.registerCommand` | Per editor. A built-in ID or namespaced ID with an optional keyboard event.  | One handler per ID. A duplicate throws. A registered handler runs before the built-in. | find, lsp, hover, bracket match | supported |
| `Editor.dispatchCommand`                           | Host.                                                                        | Runs in one editor operation.                                                          | Platform command bus            | host      |
| `scope.command`                                    | Namespaced ID, title, optional shortcut, mutation flag and handler per view. | Removed with the scope or the registration. Returning `false` declines the shortcut.   | user plugins                    | supported |
| Typed command arguments                            | —                                                                            | —                                                                                      | —                               | planned   |

### Input

| Hook                       | Scope, phase, rights                                                                                    | Order, cancel, dispose                                                                           | Consumer                                   | Status       |
| -------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------ | ------------ |
| `registerPressParticipant` | View context. Asked before a press becomes a caret; `true` claims it.                                   | Registration order; first claim wins; the editor prevents the default.                           | diff, definition links                     | supported    |
| `registerNonCaretRows`     | View context. Caret moves step over the rows.                                                           | Claimed during creation only.                                                                    | diff                                       | supported    |
| `registerKeymapContextKey` | View context. Read when a key is matched.                                                               | Unregistered keys read false.                                                                    | find, completion, signature help           | supported    |
| `onDidType`                | View context. After the typed edit lands.                                                               | Not claimed by the editor; the contribution must dispose it.                                     | auto-close consumers                       | supported    |
| `EDITOR_PASTE_HANDLER`     | Language feature token. First handler that answers takes the paste.                                     | Selector score, then priority, then registration order.                                          | built-in paste handlers                    | supported    |
| Keymap bindings            | `scope.command` contributes a default. The host can supply `EditorKeymapOptions.packs` and `.bindings`. | A host binding wins in the same context. Conflicting plugin defaults report `SHORTCUT_CONFLICT`. | A hosted editor contributes commands only. | supported    |
| Text commit gate           | View context. Allow or reject text from every source before it commits.                                 | See the input section below.                                                                     | modal example                              | experimental |
| Replace the input loop     | —                                                                                                       | Rejected below.                                                                                  | —                                          | unsupported  |

### Syntax and language features

| Hook                                                                   | Scope, phase, rights                                               | Order, cancel, dispose                                                | Consumer                       | Status    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------ | --------- |
| `registerSyntaxProvider`                                               | Per editor. Creates a session per document.                        | First provider returning a session wins; change reloads the session.  | tree-sitter                    | supported |
| `registerHighlighter`                                                  | Per editor. Session per document; `initialHighlightStatus`.        | First provider returning a session wins.                              | shiki                          | supported |
| `registerViewportHighlighter`                                          | Per editor. Reads bounded parts of the current text synchronously. | One provider. Explicit host tokens and accepted ranges take priority. | lexical                        | supported |
| `createEditorLanguageFeatureToken`, `registerProvider`, `getProviders` | Library-defined, many providers.                                   | Language match, then priority, then registration order.               | lsp/editor, hover              | supported |
| `createEditorCapabilityToken`, `scope.provideCapability`, `get`        | Library-defined, one owner per editor.                             | A second owner throws. No change subscription.                        | find, minimap, merge conflicts | supported |

The low-level contribution context uses `registerFeature`. A plugin created with
`definePlugin` uses `scope.provideCapability(token, controls)`. Read the controls
with `editor.get(token)` from an application or `scope.get(token)` from another
plugin. The registration ends with the scope. `scope.insertText` respects the
view's text gates, composition and read-only state.

Use `acquireFoldMarkers(context)` from `@singapore-editor/dom` in a low-level
plugin's `activate` hook to read syntax or indentation ranges through
`snapshot.foldMarkers`. The [sticky headers](../../packages/scope-lines/src/stickyScroll.ts)
and [guides](../../packages/scope-lines/src/index.ts) share one range index in
each view. A folding plugin adds commands. Removing the last command owner
reveals the collapsed rows and keeps the index while a reader still needs it.

A viewport highlighter returns an `EditorTokenStore` in document coordinates, clipped to
the requested ranges, or `null` for an unsupported language. It runs during paint and must
avoid layout reads, editor mutations and unbounded scans. The editor calls it on mounted
text and after edits. When no backend is installed, standalone colors can settle the
initial highlight and supply rich copy. [Preview colors](../syntax/tree-sitter.md#lexical-first-paint)
have neither right. A throwing provider leaves the underlying colors intact. Call
`invalidate()` on the registration when a synchronous color source changes, such as
an imported theme. This repaints eligible text without restarting analysis.

To provide a view plugin on demand, pass an `EditorDemandPluginLoader` as the second argument to
`createEditorLanguageFeatureToken`. The first registration using that token supplies the loader
to its editor. Registrations with the same ID share the channel, and every provider in that
channel keeps the plugin alive. Register providers with the feature's exported token to supply
its loader. A token declared with the same ID alone can join an existing channel.

The token caches the factory across editors. Each editor calls the factory when it gains demand.
If the last provider leaves before the load completes, the editor discards its pending activation.

### Content views

`Editor.mountContentView(element, revealLine)` gives one plugin the scrollport and
returns a disposable. The editor hides its row surface, routes focus, logical scroll
offsets and content-height changes to the mounted element, and restores rows on
release. The view contribution's `revealLine` routes to the provided row callback.

The DOM host deactivates plugins declaring `requiresRows: true` for the duration
of the mount, including late registrations, and activates them again on release.
Gutter lanes resume in their original order by ID. New lanes follow in registration order.
Other contributions receive a document update and can inspect
`snapshot.rowsSuspended`. Collaboration keeps the session alive but suspends
selection publishing. The article is outside the row keymap root. Hosted keymaps
should leave Mod+F unmatched for article focus to allow browser Find.

### Display projection

| Hook                              | Scope, phase, rights                                          | Order, cancel, dispose                                       | Consumer                 | Status    |
| --------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------ | --------- |
| `EditorInjectedTextRowProvider`   | Per editor. Rows derived from a `TextReadSnapshot`.           | `onDidChangeInjectedTextRows` invalidates.                   | diff, merge conflicts    | supported |
| `EditorInlineReplacementProvider` | Per editor. Called when the parse settles; providers compose. | Outermost span first.                                        | markdown                 | supported |
| `EditorGutterContribution`        | Per editor. Cells created, updated, disposed by the gutter.   | Unique `id`; `interactive` cells take pointer events.        | line, fold, diff gutters | supported |
| `getRowPresentation`              | View context. Element handle with an abort signal.            | Aborts before text replacement, recycling and view disposal. | decode                   | supported |
| `scope.inlineReplacements`        | Per view. Contribute display ranges without changing text.    | Invalidate explicitly, or dispose with the view.             | composer                 | supported |
| Fold map, word wrap               | Host methods.                                                 | —                                                            | Platform                 | host      |
| `DisplayProjectionRegistry`       | Internal composition point.                                   | —                                                            | —                        | internal  |

### Decorations

| Hook                                                 | Scope, phase, rights                                                    | Order, cancel, dispose                                                | Consumer            | Status    |
| ---------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------- | --------- |
| `EditorDecorationContribution` + `decorations` store | Per editor. Entries follow edits; `handleEditorChange(change \| null)`. | Entries owned per source; a throwing update removes the contribution. | diff                | supported |
| `setRowDecorations`, `clearRowDecorations`           | Decoration context. Keyed by `sourceId`.                                | A second owner of a source ID is rejected.                            | diff                | supported |
| `setRangeHighlight`, `clearRangeHighlight`           | View context. CSS highlight by name.                                    | Names are not owned; prefix with `highlightPrefix`.                   | bracket match, find | supported |

### Frame work

| Hook                                 | Scope, phase, rights                                                     | Order, cancel, dispose                                 | Consumer               | Status      |
| ------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------ | ---------------------- | ----------- |
| `EditorViewContribution.update`      | One snapshot per pass; measure first, then write.                        | Reentrant requests queue, depth capped at 32.          | all view contributions | supported   |
| `requestViewUpdate`                  | View context. Schedules a `layout` pass.                                 | Coalesced into the queue.                              | minimap, sticky scroll | supported   |
| `captureVisiblePaint`, `snapshotKey` | Paint restoration.                                                       | A pending capture at restore removes the contribution. | scope lines            | supported   |
| `captureDocumentHeadings(source)`    | Supplies headings by buffer row for the supplied text snapshot.          | Can describe rows outside the live viewport.           | markdown               | supported   |
| Frame callback, work scheduler       | `scheduleFrame`, `workScheduler`, `secondaryWorkScheduler` are internal. | —                                                      | —                      | unsupported |

### Scrolling

| Hook                                                     | Scope, phase, rights                                           | Order, cancel, dispose                          | Consumer               | Status    |
| -------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------- | ---------------------- | --------- |
| `updateViewport`                                         | View contribution. Display rate, no snapshot rebuild.          | Only contributions that define it are visited.  | minimap, sticky scroll | supported |
| `setScrollPosition`, `revealLine`                        | View context. Updates both axes.                               | —                                               | find, diff             | supported |
| `getRowTopForOffset`                                     | View context. Projected source row top in logical pixels.      | Read only, including unmounted rows.            | Markdown split demo    | supported |
| `prepareLineReveal`                                      | Optional view context hook. Prepares colors without scrolling. | Abort the request when the target is abandoned. | minimap                | supported |
| `reserveOverlayWidth`, `onDidChangeReservedOverlayWidth` | View context.                                                  | Never coalesced.                                | find, minimap          | supported |
| `registerWheelScrollTarget`                              | External overlay joins native scrolling.                       | Dispose with the contribution.                  | find widget            | supported |
| `Editor.onDidScroll`                                     | Host. Tracks the editor's own scroll position.                 | After the virtualizer folds the scroll in.      | Platform               | host      |

`snapshot.viewport` reports the visible row window and offsets in logical editor pixels for both
editor and page scrolling. `scrollElement` exposes native browser measurements. Use
`setScrollPosition` to move to a logical offset and `registerWheelScrollTarget` to forward wheel
input from an external overlay. Mount viewport-fixed paint in `viewportOverlayElement`. Mount
paint that moves with document rows in `contentElement`.

### Document lifecycle

| Hook                                                 | Scope, phase, rights                                | Order, cancel, dispose                                      | Consumer                | Status    |
| ---------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------- | ----------------------- | --------- |
| Update kinds `document` and `clear`                  | View contributions, after the new document renders. | No will-change phase; row handles abort before replacement. | every view contribution | supported |
| `handleEditorChange(null)`                           | Decoration contributions on replacement.            | —                                                           | diff, merge conflicts   | supported |
| `onChange`, `onInitialPaint`, `onPresentationChange` | Host options.                                       | —                                                           | Platform                | host      |
| Open, save, dirty state, file identity               | Host.                                               | —                                                           | Platform                | host      |
| Document-scoped contributions                        | —                                                   | —                                                           | —                       | gap       |

### View lifecycle

| Hook                                                                  | Scope, phase, rights                                      | Order, cancel, dispose                                                                               | Consumer         | Status    |
| --------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------- | --------- |
| `EditorPlugin.install`, `activate`, `update`, `deactivate`, `dispose` | Per editor.                                               | Phase registrations unwind with the phase; a throw unwinds partial work.                             | every plugin     | supported |
| Contribution providers (view, command, capability, edit, decoration)  | Created per editor, late providers get an initial update. | A throwing factory or update removes the contribution and logs it.                                   | every plugin     | supported |
| `createEditorLanguageFeatureToken(id, loadPlugin)`                    | Optional factory loader, run on first provider demand.    | Each editor creates its own plugin. Last provider removal cancels activation or disposes the plugin. | hover            | supported |
| `registerLogger`, `log`                                               | Per editor.                                               | A throwing logger is ignored.                                                                        | Platform logging | supported |

## Input: event order and the contract

Keydown for a key typed into the hidden input (textarea or EditContext host, both inside the scroll
element `el`):

1. Document capture handles held keys and pending chords through the shared dispatcher.
2. The native input composition guard keeps an active IME key in its input path.
3. A standalone Editor dispatcher listens at its root. A hosted Editor contributes only focus nodes and commands to the host dispatcher.
4. Document bubble runs the native text fallback after the dispatcher. Inputs and widget controls keep their native text and navigation.
5. Default action emits `beforeinput` or `textupdate`, then the editor commits.

Text reaches the document from five sources, the `pendingTextSource` values in
[inputState.ts](../../packages/editor/src/editor/input/inputState.ts): `beforeinput`, `composition`,
`deduced`, `paste` and `drop`. A key filter alone cannot stop the last four.

### Widget commands

`registerKeymapNode` attaches a widget element below the Editor focus node and installs its named commands. The host supplies the binding table. Standalone widgets can use `createEditorWidgetKeymap` to own a base dispatcher. Contributions dispose their node registrations with their lifecycle.

The modal example exports `modalPack` and contributes live `modalNormal`/`modalInsert` identifiers. Its grammar executes through `example.modal.stroke`.

### Text commit gate (experimental)

`scope.textGate(accepts)`: while any gate's `accepts()` answers false, text from every source is
refused at the same points readonly refuses it: `beforeinput`, `textupdate`, the hidden-input diff,
the keydown fallback, paste, drop and composition commit. It carries no source or text: the one
consumer, modal normal mode, refuses all of it. Proven on both routes in
[modal-input-findings.md](modal-input-findings.md).

### Rejected: replacing the input loop

VS Code lets an extension overwrite the `type` command and keeps `default:type` for delegation
([coreCommands.ts:2153](https://github.com/microsoft/vscode/blob/c1c5b32e3fd5a2f3922ea20d7d65055b8b4c47e2/src/vs/editor/browser/coreCommands.ts#L2153)).
Here the loop is `InputSelectionController`, 3,758 lines owning two input routes, composition,
hidden-input reconciliation, auto-closing, snippets and linked editing. A replacement inherits all of
that or breaks it, and two owners of one `beforeinput` is the failure a hook must rule out. The command and
text gate express the bounded modal grammar without it.
