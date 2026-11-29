# E056 paired baseline

The [baseline manifest](e056-paired-baseline.json) records two independent
Singapore package freezes for [E056 P00](../e056-platform-agnostic-core.md#p00--capture-the-paired-baseline-and-complete-the-census).
Both producers were clean. The Fregat consumer came from `git archive` at
the recorded `origin/main` commit.

## Frozen packages

The freeze contains each package's manifest, source, built exports, and assets.
The paired runner hashes 153 resolved external package roots and checks every
Vite module against the frozen package or the instrument's dependency receipt.
The browser export set omits `@singapore-editor/collaboration/server`, which
selects its Bun server entry only under the Bun condition.

On the execution host, the original evidence is under
`/work/reports/singapore-e056-p00-Q26Eps`. The root contains the original manifests,
complete dirty diffs, lockfiles, build logs, raw paired samples, and the
`capsule` directory. The capsule carries the frozen packages and a copy of the
resolved Bun store entries. Its package receipt passes `loadPackageSet` with
the same source, build, and external hashes as the original freeze. All 874
symlinks resolve within the capsule. The paired reports can show a dirty
harness checkout because this evidence and the tests were added after the
freeze. Both sides still load the frozen product bytes.

The freeze with the scope-compat fix is under
`/work/reports/singapore-e056-qualified-ucE6uu`. The clean producer at
`90d511640097a723de8f4dc630d1f12702d69471` built all 27 tasks with the
cache bypassed. Its 24 frozen packages resolve 153 external package roots.
A relocated copy returned the same package and dependency receipts. All
1,540 symlinks resolved inside the copy. The manifest records the hashes
under `scopeCompatReplay`.

## Repeat the paired comparison

Use the capsule and harness revision that correspond to the capture. Each
capsule carries its own resolved dependencies.

| Capture                                            | Capsule                                                 | Harness revision                           |
| -------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------ |
| Original Native and Shiki-backed Platform          | `/work/reports/singapore-e056-p00-Q26Eps/capsule`       | `edaea4f580d0f6d7ed31938b1f4515891a0e1fa1` |
| Tree-sitter editor-palette replay                  | Original capsule                                        | `553879ba9c8af7f7028352aae1641dc9b1ec6ce3` |
| Imported `light-plus` timeout                      | Original capsule                                        | `8ff51b1c0d104e871678bb895c821bd45a554782` |
| Scope-compat fix, Native and imported `light-plus` | `/work/reports/singapore-e056-qualified-ucE6uu/capsule` | `90d511640097a723de8f4dc630d1f12702d69471` |

From the matching harness checkout, install with `bun install --frozen-lockfile`.
The retained script runs Native first to collect fresh controls, then runs
Platform in a separate quiet hold. It uses the same package set on both sides.
Run it with a fresh results directory.

```bash
evidence=/work/reports/singapore-e056-qualified-ucE6uu
capsule="$evidence/capsule"
results=$(mktemp -d /work/reports/singapore-e056-paired-XXXXXX)
bash "$evidence/replay-browser.sh" "$capsule" "$results"
```

For a historical capture, set `capsule` to its original path before running the
script. The runner applies the frozen budgets and keeps screenshot-completion
timing advisory. [Input latency method](../../../examples/stress/README.md#input-latency-budgets)

To replay a relocated copy, pass its new path and previous absolute path to
`verify-capsule.sh` from the harness checkout. It rebases the copy's manifest
paths and runs `loadPackageSet` against the moved bytes.

```bash
bash "$evidence/verify-capsule.sh" /path/to/copied/capsule "$capsule"
```

To regenerate a freeze, use a separate clean checkout at the producer
revision in the manifest. The original producer is `singapore.commit`.
The scope-compat fix uses `scopeCompatReplay.singapore.commit`. Install the
frozen lockfile and run `bun run build --force` with the recorded runtimes,
then run these commands from the producer checkout.

```bash
freeze=$(mktemp -d /work/reports/singapore-e056-freeze-XXXXXX)
git diff HEAD --binary > "$freeze/singapore.diff"
node examples/stress/package-set.mjs "$PWD/packages" "$freeze/packages" \
  "$(git rev-parse HEAD)" \
  "$(sha256sum "$freeze/singapore.diff" | cut -d' ' -f1)" \
  "$(sha256sum bun.lock | cut -d' ' -f1)"
bash "$evidence/freeze-capsule.sh" "$freeze"
```

## Original Native and Platform captures

Native passed all 108 blocking measurements. Both browser contexts closed
with zero retained editor objects, hosted views, pending frames, and workers.
Two screenshot-completion measurements exceeded their advisory thresholds.
The 20 ms input delay rejected all 72 input-to-applied and dispatch measures.
The 20 ms frame delay rejected all 36 input-to-frame measures. The named
`ordinary/multiple/repeat/inputToFrame` floor also rejected at 25 ms.

Both original Platform runs reached final disposal after 76 measured pairs. The baseline
context reported 26 listeners after bootstrap and 27 after disposal each time.
The runner rejected both captures before a timing verdict. Both raw captures
are retained. The repeat used the same frozen bytes, runner, and budgets. Both
runs used the benchmark's earlier configuration, which started a Shiki worker.

## Pinned Fregat default

The pinned Fregat checkout defaults to `workbench.colorTheme = system`.
Chromium's paired contexts request light appearance, so Fregat selects
`light-plus` for TypeScript. The runner uses the `format: 'vscode'` route of
`platform.syntax` and supplies the `light-plus` registration from
`@shikijs/themes@4.4.3`, the version in Fregat's `packages/client-core`.
The runner checks the theme registration and the current source on the shared
Tree-sitter color session. Each view must still paint tokens, and the
structural session and minimap workers must still finish their own work.
[Fregat color mode default](https://github.com/ShaulLavo/fregat/blob/f7eaf295c4b34955d8fd108764ee927bec951b7d/packages/contracts/src/settings/boot-defaults.ts)
[Fregat editor defaults](https://github.com/ShaulLavo/fregat/blob/f7eaf295c4b34955d8fd108764ee927bec951b7d/packages/contracts/src/settings/keys.ts)
[Fregat theme registration](https://github.com/ShaulLavo/fregat/blob/f7eaf295c4b34955d8fd108764ee927bec951b7d/packages/client-core/src/themes/registration.ts)

With the original capsule, Chromium opened and painted the frozen
`short-lines` fixture with `light-plus`. The first
`highlightEdit` request carried one edit and remained pending at the
120-second post-input readiness deadline. The structural edit behind it
also remained pending. The fixture has 500,000 two-character comment lines
and 1,499,999 UTF-16 code units. It is inside Fregat's 10 Mi analysis tier
and its lines are below the 20,000-code-unit tokenization limit. A separate
typing probe on the frozen `ordinary` fixture completed with the same theme.

Debugger samples caught `computeLocalWindow` calling `widenSiblingBounds`
on each pause. The scope-compat code treats comments
as attached siblings. It walks the long run of adjacent comments and calls
`namedChild(index)` for each, which scans siblings from the start. This
makes the scan quadratic in the number of adjacent comments. It blocks the
worker before recoloring or replying, leaving the benchmark unable to
finish the disposed bootstrap. The paired runner produced zero measured
pairs and no editor lifetime receipt. The browser closed, and the heavy
runner found zero leftover processes. The manifest records the worker
trace and the paired capture. [Pinned scope-compat source](https://github.com/ShaulLavo/tree-sitter-x/blob/0c96fbfcfb4344692ffb866b0a2b26e67a85e59a/lib/scope-compat/js/session.ts)

The revised Native run passed all 108 blocking timing checks across 76 pairs.
The 20 ms controls rejected all 72 input keys and 36 frame keys. The named
frame floor rejected at 25 ms. The `platformDefaultReplay` entry records the
captures under `/work/reports/singapore-e056-default-pWFyYm`.

### Replay with the scope-compat fix

The second capsule pins built scope-compat artifact
`97d49257852882f8c800678c2b53131d7888d3be` from source
`c43a833166b6bfe7acda1d57de006f3ba244ebf9`. All 48 installed artifact
files match the pinned Git tree. The WASM matches its checksum and all
36 input hashes in the artifact's build manifest match the fixed source.
The frozen Tree-sitter worker imports the scope chunk whose source map
points to the verified `dist/session.js`.

Both unchanged Chromium comparisons passed all 108 blocking metrics with
the existing budgets. Native measured 76 pairs and Platform measured 78.
Each had two advisory screenshot-completion exceedances. The fresh 20 ms
delays rejected all 72 input metrics and all 36 frame metrics. The named
repeat frame metric rejected at 25 ms.

Platform completed the `short-lines` typing bootstrap on both sides.
The shared `light-plus` session and the structural session answered at
revision 24, and the minimap rendered that revision. The verified captures
contain 158 worker readiness observations per side. Both contexts closed
with 27 listeners, matching their initialized counts. Native went from
28 to 26 listeners on both sides. Both configurations had zero retained
editor objects, hosts, pending frames and workers. The runtime graphs
contained zero escaped modules. The heavy runner found zero leftover processes.

## Tree-sitter editor-palette replay

The qualified editor-palette replay used `platform.syntax` with
`format: 'editor'`. Reproduce it with the harness at
`553879ba9c8af7f7028352aae1641dc9b1ec6ce3` and the original capsule.
At startup, the runner reveals the third split view so it can paint the
fixture. The input reset hides it before measurement.

The editor-palette replay reproduced the listener increase with Shiki absent.
Chromium found the added `message` handler on Tree-sitter's page-scoped
`MessagePort`. The first range analysis on `short-lines` creates that channel
and reuses it for the life of the page. Platform now runs its disposed
bootstrap on `short-lines` so the listener already exists when collection starts.
Final cleanup still compares against the exact bootstrap count and requires
zero retained objects in the existing weak-reference observations.

The separate GitHub Dark replay reached an unanswered imported-theme highlight
edit and a queued structural parse after the first `short-lines` typing burst.
The focused reproduction left both requests pending at the 120-second deadline.
The manifest links those captures alongside the editor-palette replay.

The unchanged editor-palette comparison passed all 108 blocking metrics across 76
measured pairs. The runner used the original capsule on both sides and applied
every frozen budget. Two screenshot-completion metrics exceeded their advisory
thresholds. Both contexts finished with 27 listeners, matching the observed
bootstrap count, and zero retained editor objects, hosts, frames, or workers.

The replay used a new measurement hash. Its Native comparison passed all 108
blocking metrics. Fresh 20 ms controls rejected all 72 input metrics and all
36 frame metrics. The named frame floor rejected at 25 ms. The `platformTreeSitterReplay`
entry in the manifest records the new result and diagnostics under
`/work/reports/singapore-e056-platform-oj2Itl`. The producer receipt and the
original Native and Platform captures remain under the original evidence root.

## Document and WorkspaceEdit contracts

Singapore's [built-export transaction test](../../../packages/editor/test/workspaceEditBaseline.node.test.ts)
uses the same `core/document` entry as Fregat. It commits two live buffers,
including a sequence with a logical-only leg, and reverses both. It checks the
sequence receipt and reverse order, keeps both leases active through
compensation, then proves each buffer's previous dirty state and undo or redo
history returned.

```bash
bun run --cwd packages/editor test \
  test/workspaceEditBaseline.node.test.ts test/documentSession.test.ts \
  test/documentPublication.node.test.ts test/preparedDocument.test.ts \
  test/public-api.test.ts
```

Use Fregat's own suites for application behavior. In a disposable archive of
the consumer commit, install its frozen lockfile with `--backend=copyfile`.
Run the [test installer](../../../examples/stress/test/e056-fregat-install.ts)
with the archive and capsule directories as arguments. It selects Singapore's
built exports inside the archive's `node_modules` and checks the loaded
`core/document` path and bytes. Fregat supplies React and React DOM 19.3.1.
The installer checks that core and Fregat resolve the same Hotkeys 0.0.5
instance. Build Fregat's in-tree package with `bun run build:workspaces`.
The original evidence root retains its `replay.sh`. The second replay uses
the same suite selection. Run it from the installed harness checkout with
a fresh results directory.

```bash
evidence=/work/reports/singapore-e056-qualified-ucE6uu
results=$(mktemp -d /work/reports/singapore-e056-fregat-XXXXXX)
bun /work/heavy-runner/current/run.js --host local --class suite e056-fregat-replay -- \
  bash "$evidence/replay-fregat.sh" "$evidence/capsule" "$results"
```

Five Singapore suites passed, and the new transaction test passed a second
run. With each capsule, Fregat passed 105 web unit and integration cases,
60 server cases, and 22 Chromium cases. The second run also verified that the
installed Fregat `light-plus` module had the same bytes as the paired harness
and removed the disposable Fregat archive. The table locates related suites
and user scenarios outside these runs.

| Contract                                   | Existing Fregat proof                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document and view identity                 | `document-state.test.ts` checks stable read identity, independent scroll, shared change publication, version-only updates and exact live-target stamps. `editor-controller.test.tsx` checks mounted controller identity.                                                                                                                                                                      |
| Shared views and history                   | `retention-acceptance-views.browser.tsx` edits a shared document, closes either view and undoes from the survivor. `retention-acceptance-handoff.browser.tsx` switches layouts and checks view identity, independent selections and mounted paint. The `editor-split-folds` and `editor-split-actions` scenarios cover remount folds and scroll separately.                                   |
| Prepared open                              | `prepared-document.test.ts` checks theme identity. `prepared-open.browser.tsx` checks joined preparation, invalidated leases, worker request counts and rendered tokens.                                                                                                                                                                                                                      |
| WorkspaceEdit                              | `workspace-edit-service.test.ts` covers group undo and redo, finalize failure, local reverse and recovery locks. `workspace-edit-settlement.test.ts` covers publication and failed compensation with the in-process server. The server's `src/fs/tests/workspace-edit.test.ts` covers the journal and disk effects. `workspace-edit-presentation.browser.tsx` drives the confirmation dialog. |
| Environment identity                       | `environment-restore.test.tsx` covers A to B to A with retained dirty text. `language-server-documents.test.ts` checks session reuse, ownership changes and protocol retirement.                                                                                                                                                                                                              |
| Cached paint                               | The `editor-reload-paint` and `editor-reload-paint-slow-font` scenarios inspect the paint during reload; `prepared-open.browser.tsx` checks the handoff from saved paint to authoritative source.                                                                                                                                                                                             |
| Hosted keymap                              | `command-focus.browser.tsx`, `chord.test.ts`, and the `editor-format-chord` scenario cover hosted focus, chord resolution, and key delivery.                                                                                                                                                                                                                                                  |
| Plugin construction                        | `syntax-highlighting.test.ts`, `syntax-settings.browser.tsx`, and `prepared-open.browser.tsx` cover provider choices, worker requests, and prepared paint.                                                                                                                                                                                                                                    |
| Diff panes                                 | `diff-attachment-ready.browser.tsx`, `diff-split-scroll.browser.tsx`, and `diff-expansion.test.tsx` cover attached surfaces, scroll, and expansion.                                                                                                                                                                                                                                           |
| Search results                             | `search-result-editor-utils.test.ts`, `search-result-virtual-list.test.ts`, and the `search-result-line-pick` scenario cover excerpts, virtualization, and source navigation.                                                                                                                                                                                                                 |
| Readonly views                             | The `editor-paged-readonly` scenario covers trusted input and navigation. `search-result-editor-pool.test.ts` and `diff-attachment.test.tsx` cover projection updates.                                                                                                                                                                                                                        |
| TUI tokenization and shared diff utilities | `apps/tui/src/viewer/tests/find.test.ts` runs the Tree-sitter tokenizer. `packages/client-core/src/git/tests/diff-files.test.ts` checks shared diff utilities.                                                                                                                                                                                                                                |
| Package resolution                         | The archived producer and the test installer's receipt identify the selected build. The paired runtime graph checks the browser bundle.                                                                                                                                                                                                                                                       |
