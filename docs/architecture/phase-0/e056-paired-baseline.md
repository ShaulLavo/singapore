# E056 paired baseline

The [baseline manifest](e056-paired-baseline.json) pins the Singapore producer and
the Fregat consumer used for [E056 P00](../e056-platform-agnostic-core.md#p00--capture-the-paired-baseline-and-complete-the-census).
Both checkouts were clean when the producer was frozen. The Fregat copy came
from `git archive` of the recorded `origin/main` commit.

## Frozen packages

The freeze contains each package's manifest, source, built exports, and assets.
The paired runner hashes 153 resolved external package roots and checks every
Vite module against the frozen package or the instrument's dependency receipt.
The browser export set omits `@singapore-editor/collaboration/server`, which
selects its Bun server entry only under the Bun condition.

On the execution host, the evidence is under
`/work/reports/singapore-e056-p00-Q26Eps`. The root contains the original manifests,
complete dirty diffs, lockfiles, build logs, raw paired samples, and the
`capsule` directory. The capsule carries the frozen packages and a copy of the
resolved Bun store entries. Its package receipt passes `loadPackageSet` with
the same source, build, and external hashes as the original freeze. All 874
symlinks resolve within the capsule. The paired reports can show a dirty
harness checkout because this evidence and the tests were added after the
freeze. Both sides still load the frozen product bytes.

## Repeat the paired comparison

Use a clean checkout at the producer commit and the runtime versions in the
manifest. Install with `bun install --frozen-lockfile` and run `bun run build`.
Then freeze the built packages with the existing runner.

```bash
git diff HEAD --binary > "$evidence/singapore.diff"
node examples/stress/package-set.mjs "$PWD/packages" "$evidence/packages" \
  "$(git rev-parse HEAD)" \
  "$(sha256sum "$evidence/singapore.diff" | cut -d' ' -f1)" \
  "$(sha256sum bun.lock | cut -d' ' -f1)"
```

Collect the two default quiet configurations under the execution host's
resource policy. Run them separately when the host bounds each quiet hold.
When reusing the retained capsule, set `packages` to its `capsule/packages`
directory and write the new evidence to a fresh directory.

```bash
packages="$evidence/packages"
results=$(mktemp -d /work/reports/singapore-e056-paired-XXXXXX)
for configuration in native platform; do
  bun run bench:input:paired \
    --baseline "$packages" --candidate "$packages" \
    --only "$configuration" --output "$results/paired-$configuration.json.gz" \
    --sensitivity-directory "$results/sensitivity"
done
```

The same package set on both sides gives an unchanged comparison. The runner
uses the historical timing thresholds, runs the actual input and frame delay
controls, and asks Chromium to exercise native input, shared views, rendering,
and disposal. It reports screenshot-completion timing separately as advisory.
See the [input latency method](../../../examples/stress/README.md#input-latency-budgets).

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

## Tree-sitter Platform replay

Platform now uses the same `platform.syntax` plugin setup as pinned Fregat.
Its shared Tree-sitter worker supplies structure and colors through Fregat's
built-in editor-palette mode. At startup, the runner reveals the third split
view so it can paint the fixture. The input reset hides it before measurement.
[Fregat plugin composition](https://github.com/ShaulLavo/fregat/blob/f7eaf295c4b34955d8fd108764ee927bec951b7d/apps/web/src/features/editor/utils/plugins.ts)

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

The unchanged Platform comparison passed all 108 blocking metrics across 76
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
The retained `replay.sh` records the exact setup, test commands, and teardown.

Five Singapore suites passed, and the new transaction test passed a second
run. Fregat passed 105 web unit and integration cases, 60 server cases, and
22 Chromium cases. The table also locates related suites and user scenarios
that were outside this run.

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
