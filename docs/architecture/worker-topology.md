# Worker Topology

This document records cache ownership, cache limits, and restart behavior for worker owners that
exist today. A worker owner is the object responsible for creating the worker, exposing inspection,
owning disposal, and defining what happens after a worker failure.

## Summary

| Owner                      | Package                            | Cache limit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Restart behavior                                                                                                                                                                                                                                                                                            |
| -------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TreeSitterWorkerClient`   | `@singapore-editor/tree-sitter`    | Per worker document cache keeps at most 6 parsed snapshots and at most 8,000,000 retained source units, while preserving the newest 2 snapshots. Optional VS Code theme highlighting lazily loads `@shaulavo/tree-sitter-scope-compat` and keeps a bounded 32-entry `ScopeTheme` LRU cache plus per-document cached scope results for sub-ms theme switches. Owner-side source chunk accounting is per live document and cleared on document disposal, source-cache errors, crash, or owner disposal. | A crash terminates the worker, rejects pending requests, clears owner caches, and leaves lifecycle `crashed`. The next request on the same owner creates a fresh worker generation; failed requests are not replayed automatically. Disposal detaches callbacks and immediately terminates the worker.      |
| `MinimapWorkerOwner`       | `@singapore-editor/minimap`        | No cross-document worker cache. The client owns one current minimap projection, one queued update, latest token source, style signatures, and a CSS color cache cleared on theme/style invalidation or disposal.                                                                                                                                                                                                                                                                                      | A crash terminates the worker and leaves lifecycle `crashed`. There is no automatic restart on the same owner; recreate the minimap contribution/client. Disposal detaches listeners, terminates the worker immediately, and settles the disposal promise.                                                  |
| `ShikiWorkerOwner`         | `@singapore-editor/shiki`          | Owner caches theme-request promises by sorted theme key. Worker caches one tokenizer per open document and highlighters by sorted language/theme key. These caches are lifecycle-scoped, not size-bounded.                                                                                                                                                                                                                                                                                            | A crash terminates the worker, rejects pending requests, clears owner theme cache, and leaves lifecycle `crashed`. The next request on the same owner creates a fresh worker generation; failed requests are not replayed automatically. Disposal detaches callbacks and immediately terminates the worker. |
| `TypeScriptLspWorkerOwner` | `@singapore-editor/typescript-lsp` | No owner-side document cache. The owner tracks posted-message count, listener counts, and last error. The worker owns LSP document/project state for the lifetime of the worker.                                                                                                                                                                                                                                                                                                                      | A crash posts `$/serverExited` to the client, terminates the worker, clears listeners, and leaves lifecycle `crashed`. There is no automatic restart on the same owner; recreate the LSP transport/session/connection.                                                                                      |

There is no separate document worker owner. The main-thread document engine is the document truth ([ADR 003](../adr/003-document-on-main-thread.md)).

## Opening a large source

When a view opens nonempty text with a registered grammar, its Tree-sitter
provider starts the worker and the language loader while the editor creates
the text buffer. The view's lease owns this preparation. The worker is still
idle for plain text or a language the provider does not recognize.

The [document delivery service](../../packages/core/src/document/analysis/documentDelivery.ts)
can pin the beginning of a revision for a worker that explicitly supports
prefixes. The Tree-sitter adapter requests this only for the first viewport
parse. The pin carries the full length and the original revision identity.
Only a bootstrap request with its exact pin and expected prefix size can read
it. Ordinary pinning and incremental edits require a complete source. A prefix
never advances the endpoint's acknowledged revision.

For complete analysis the same connection sends the current revision through
the ordinary document reader. The [source sender](../../packages/tree-sitter/src/treeSitter/sourceTransfer.ts)
divides a large reset into acknowledged posts. The worker builds the next
snapshot privately. Only the last part can replace the readable revision.
Subsequent pins for this document wait for that acknowledgement. Other
registrations can proceed independently. A release, replacement registration or
worker shutdown drops any unfinished reset and its retained text.

## Spellcheck worker

`SpellcheckService` starts one dictionary worker on demand and shares it across views that use the
service. The service keeps accepted words and sends them to a replacement worker before replaying
pending checks and suggestions.

A crash, message transport failure, expired request deadline, or temporary dictionary fetch failure retires the worker. The service
starts one replacement for all pending requests. Each request gets at most one replay and each
attempt has its own deadline. After two consecutive failed workers, requests fail for five seconds.
The next request after that cooldown can start a fresh worker. A successful reply resets the failure
count. Network interruptions, HTTP 408 and 429, and server errors can retry. A permanent HTTP failure
or unreadable dictionary clears spelling marks and stops the service. Create a new service after the dictionary is repaired.

## Explicit Worker Owners

There are no package-level worker helpers. Callers own worker lifetimes explicitly. The helpers in the table do not exist.

| Runtime         | Missing helper                                                                                                                                                                                                              | Required owner path                                                                                          | Notes                                                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tree-sitter     | `registerTreeSitterLanguagesWithWorker`, `parseWithTreeSitter`, `editWithTreeSitter`, `queryRangeWithTreeSitter`, `selectWithTreeSitter`, `disposeTreeSitterDocument`, `disposeTreeSitterWorker`, `inspectTreeSitterWorker` | `TreeSitterWorkerClient` or `createTreeSitterWorkerBackend()` owned by the editor runtime or syntax provider | Removed from the worker client and package index. First-party tests, benchmarks, and structural selection create or receive an owner explicitly. |
| Shiki tokenizer | `createShikiHighlighterSession`, `loadShikiTheme`, `disposeShikiWorker`                                                                                                                                                     | `createShikiWorkerOwner()` owned by the editor runtime, highlighter provider, or diff syntax service         | Removed from the worker client and Shiki package index. The Shiki plugin and diff syntax service create owners explicitly.                       |
| Minimap         | None                                                                                                                                                                                                                        | `MinimapWorkerOwner` owned by the minimap client                                                             | No singleton compatibility path exists.                                                                                                          |
| TypeScript LSP  | None                                                                                                                                                                                                                        | `TypeScriptLspWorkerOwner` owned by the plugin transport or server session                                   | No singleton compatibility path exists.                                                                                                          |

Do not reintroduce package-level worker singletons. New integration code must accept an explicit
owner, backend, or session factory and must dispose that owner during editor/runtime teardown.

## Markdown presentation

Preview requests a complete tree from the current Tree-sitter worker only when a
Markdown article needs one. The [records reader](../../packages/tree-sitter/src/markdownPresentation.ts)
binds each records array to a live session and its parsed text revision. The
worker reads `presentation({ input })` from that session's current snapshot.
If the worker restarts or the read fails, the session reparses the same revision
once and retries. A newer edit or disposal supersedes recovery. After a second
failure, Preview shows read-only source until fresh records arrive.
It returns the block tree and front matter without the duplicate source string.
A view keeps one extraction active and only the latest pending request. Results from
an older revision, input state or disposed view are discarded. A shared highlighting
service shares its worker. Independent syntax sessions may still parse separately.

## Tree-sitter Syntax Worker

Owner: `TreeSitterWorkerClient`.

Inspection:

- `lifecycle`
- `pendingRequests`
- `workerGeneration`
- `cache.registeredLanguages`
- `cache.sourceChunks.documents`
- `cache.sourceChunks.sentChunks`
- `cache.sourceChunks.sourceEpochs`
- `lastError`

Caches:

- Owner language registration signatures prevent reposting unchanged language descriptors.
- Owner source chunk retention tracks which piece-table source chunks have already been sent for
  each document. It stores chunk ids and epochs, not source text.
- Worker document caches store parsed snapshots and Tree-sitter trees per document.
- Worker language runtimes keep parser/query state per registered language.
- Worker source caches store chunk payloads needed to resolve piece-table backed input.

Limits:

- Parsed snapshot retention is capped by `MAX_RETAINED_SNAPSHOTS = 6` per document.
- Retained parsed source is capped by `MAX_RETAINED_SOURCE_UNITS = 8_000_000` per document.
- The two newest parsed snapshots are preserved even when the source-unit cap is exceeded.
- Older snapshots are evicted by least-recent use among snapshots older than the newest two.
- Owner-side source chunk accounting has no numeric cap; it is bounded by live document count and is
  cleared by document disposal, source-cache invalidation, crash, or owner disposal.

Disposal and restart:

- `disposeDocument(documentId)` invalidates owner source chunk accounting and posts
  `disposeDocument` to the worker once the document's requests have settled. When some are still
  running it first posts `closeRuntimeSession`, which stops a sliced range query at its next
  pause. The worker forgets the document at once and frees its trees
  after the first 20 ms without a new request, a few milliseconds at a time, answering when the
  last one is freed, so a document opened in its place is not parsed behind the release. An idle
  fence waits for it.
- `dispose()` detaches callbacks and immediately terminates the worker. A busy worker cannot
  acknowledge disposal, so the owner sends no disposal request and waits for no acknowledgement.
- The owner clears language/source accounting, rejects pending requests, and leaves lifecycle
  `disposed`.
- On native worker error, the owner terminates the worker, rejects pending requests, clears
  language/source accounting, stores `lastError`, and leaves lifecycle `crashed`.
- The next request on the same owner creates a new worker generation and runs `init` again.
- Callers must reissue failed parse/query work. The owner does not replay failed requests.

Language and highlighter plugins in one editor can use the same view-owned provider.
Its worker starts with language preparation or the first analysis request.
Disposal of the view's provider starts termination immediately, including when
the first grammar failed to load.

To share grammars and a worker across views, create a `TreeSitterSyntaxProvider` and pass it to
each view's language or syntax plugin. Highlighter plugins can use it through `syntaxProvider`.
The app or kit calls `provider.dispose()` when it shuts down. Set `idleTimeoutMs` to retire the
worker after the last view or analysis lease releases it. A new lease cancels the timer or
starts a fresh worker if the old one retired. Grammar registrations held by the provider
survive idle retirement. If you supply a `workerOwner`, you own that worker's shutdown.

The read-only slice API uses this same worker and parser engine without a document source connection. Slice views share a registration while they use the same grammar and query. Slice registrations have their own lifetime and never replace a resident editor's language registration. Grammar preparation carries no text. Each analysis request owns a bounded text string and an ephemeral parser and tree. A reply carries packed tokens, and the viewport highlighter can retain those tokens in its own bounded cache. Disposing a highlighter cancels its work, releases its query registration and clears its cache. A caller-supplied worker owner stays alive for its other views and can reuse its loaded grammars.

## Find Regex Worker

Each find controller owns up to two workers. One counts matches for the widget. The other handles navigation, replace, and select-all commands. The worker asks for search windows in order and pulls each window in chunks of up to 262,144 UTF-16 units. A selection scope includes the complete lines at its edges for anchors and lookarounds. Line-local forward commands try the cursor's line first. A pattern that can cross line breaks reads the full window for that scope. Each worker uses the same window matcher as literal search.

The controller discards replies for superseded requests and checks the snapshot before applying matches or edits. New queries, document changes, closing Find, and disposal terminate outstanding workers. The two-second deadline also terminates a worker during `RegExp.exec`. Completed workers release their snapshot copy. Literal search runs on the editor thread and can paint the viewport synchronously.

## Minimap Worker

Owner: `MinimapWorkerOwner`, with `MinimapWorkerClient` owning the editor-facing projection state.

Inspection:

- `lifecycle`
- `postedRequests`
- `lastError`

Caches:

- The worker renderer holds one current minimap document summary, token list, selections,
  decorations, layout, and frame state.
- The client keeps the latest full-document snapshot reference, latest token source, one pending
  coalesced update, current render token, style signatures, and slider feedback state.
- The client `ColorResolver` caches resolved CSS colors by input string. It is cleared on base
  style/theme invalidation and disposal.

Limits:

- There is no cross-document minimap cache.
- There is one queued pending update per client; rapid content/token/viewport updates are merged.
- The color cache has no numeric cap because it is scoped to one minimap client and cleared on
  style invalidation/disposal.

Disposal and restart:

- `dispose()` detaches listeners, terminates the worker immediately, and resolves its promise.
  Repeated calls return the same promise. A termination failure rejects it and records `lastError`.
- Termination releases the worker's renderer state, canvas contexts, raster, and queued requests.
  The renderer owns only worker-local memory; its standalone `dispose()` clears its state reference.
- The client cancels scheduling, clears its color cache, and reports disposal failures.
- Late worker messages and errors are ignored by the owner after its worker handle is released.
- Native worker errors and failed posts share the same cleanup. The original error reaches
  `onError`, and failed posts return `false`, even when termination fails.
- Cleanup retains any termination failure after releasing the handle. Subsequent disposal callers
  share one rejected promise and lifecycle stays `crashed`; successful cleanup lets disposal resolve.
- There is no automatic restart on the same owner. Recreate the minimap contribution/client to get a
  new worker.

## Shiki Tokenizer Worker

Owner: `ShikiWorkerOwner`.

Inspection:

- `lifecycle`
- `pendingRequests`
- `cache.themeRequests`
- `workerGeneration`
- `lastError`

Caches:

- Owner theme request cache stores in-flight and resolved theme loads by sorted theme key.
- Worker `documents` stores one incremental tokenizer per open document.
- Worker `documentTasks` serializes operations per document.
- Worker `highlighterPromises` stores Shiki highlighters by sorted language/theme key.

Transport:

- Token results use the same `PackedEditorTokens` structure-of-arrays transport as Tree-sitter:
  three transferable `Uint32Array` buffers (`starts`, `ends`, and `styleIds`) plus a value-interned
  style palette.
- Each Shiki highlighter session retains the packed arrays in an `EditorTokenStore` created by
  `EditorTokenStore.fromPacked()`. Full results replace the store; packed edit patches update it
  through `applyPatch()`. The editor reads tokens through the store's indexed accessors.

Limits:

- Owner theme-request cache has no numeric cap. Failed theme requests delete their key; owner
  disposal or crash clears the cache.
- Worker document tokenizer cache is bounded by open Shiki highlighter sessions. Session disposal
  posts `disposeDocument`, which deletes that document state.
- Worker highlighter cache has no numeric cap while the worker is alive. It is lifecycle-scoped and
  cleared on full worker disposal/crash.

Disposal and restart:

- `disposeDocument(documentId)` posts a document disposal request without creating a worker if none
  exists.
- `dispose()` detaches callbacks and immediately terminates the worker. A busy worker cannot
  acknowledge disposal, so the owner sends no disposal request and waits for no acknowledgement.
- The owner clears its theme cache, rejects pending requests, and leaves lifecycle `disposed`.
- Session-level late tokenizer results are ignored after the highlighter session is disposed.
- On native worker error, the owner terminates the worker, rejects pending requests, clears owner
  theme cache, stores `lastError`, and leaves lifecycle `crashed`.
- The next request on the same owner creates a new worker generation. Failed requests are not
  replayed automatically.

## TypeScript LSP Worker

Owner: `TypeScriptLspWorkerOwner`.

The plugin and direct server session choose one module worker. The default is TypeScript 7
with `engine: 'ts-rust'`. A pool key identifies one version and engine. Release the old
connection before changing either, or use a separate key. The page uses the same language
client and worker transport in each case.

The plugin sends the first complete workspace after connecting. Both version 7 workers hold
open documents until that first set arrives. Direct clients can initialize without a seed.
Only the selected worker fetches a compiler. Its Wasm module includes the standard library.

- **ts-rust** owns one Wasm instance. It applies workspace changes and unsaved text in message
  order. Changes to open membership or package links reach the service even when the file text
  stays the same. The worker maps returned edits and locations to the open file that supplied
  the text. Cancellation can suppress a reply while earlier work is still running.
- **tsrs** runs a single-threaded WASI command. Singapore's stdio transport frames its messages.
  The command suspends on reads and timers using JSPI. The worker writes workspace files to
  an in-memory filesystem and notifies the server of disk changes. Open documents use LSP sync.

Inspection:

- `lifecycle`
- `postedMessages`
- `messageListeners`
- `errorListeners`
- `lastError`

Caches:

- The owner has no document cache and no language-service cache.
- Version 6 keeps one versioned file store and one TypeScript document registry for the
  workspace. Each configured project gets its own compiler options and roots. The worker
  starts services on demand and shares identical standard library requests. Files outside
  configured projects can be served by the inferred project.
- Source updates flow through `editor/typescript/upsertFiles` and `deleteFiles`. Adding or
  removing a source refreshes membership. A configuration change, including an inherited
  file, or a package metadata change invalidates the workspace's services.
- LSP document/project state is cleared by LSP shutdown/exit handling or worker termination.

Limits:

- Owner-side memory is bounded to counters/listener sets and last error.
- Worker-side TypeScript service memory is lifecycle-scoped and not size-bounded by the owner. It
  is the program's: 1.1 GB for Platform's `apps/web` (9,341 files), measured by
  `bench/fileProvider.ts`.

Disposal and restart:

- `terminate()`/`dispose()` detaches listeners, terminates the worker, clears owner listener sets, and
  leaves lifecycle `disposed`.
- Native worker errors mark lifecycle `crashed`, record `lastError`, detach listeners, terminate the
  worker, post `$/serverExited` (`LSP_SERVER_EXITED` in `@singapore-editor/lsp`) with the error to
  the message listeners, and then notify owner error listeners. `LspConnection` reports the close
  that follows as `LspServerExitedError`, once, and sets status `error`.
- The owner does not recreate the worker after `crashed` or `disposed`; `postMessage` fails once the
  lifecycle is not `ready`.
- Restart requires a new LSP transport/session/connection, which creates a new owner.

## Required Policy For New Worker Owners

Every new worker owner must document:

- lifecycle states and inspection shape
- request accounting and cancellation behavior
- cache ownership and numeric limits, or an explicit statement that the cache is lifecycle-scoped
- document disposal behavior
- worker disposal acknowledgement semantics
- native worker error behavior
- whether restart is automatic, lazy on next request, or requires owner recreation
