# Browser editor comparison

A headless Chromium experiment for Singapore, Monaco and CodeMirror 6. It records
large-file open, isolated keystrokes, scroll work and post-GC JavaScript heap.
A separate build measures small core and TypeScript editor imports.

## Reproduce

Use a fresh Singapore checkout, Bun 1.4.4 and Node 26 or newer.

```sh
bun install --frozen-lockfile
bun run --cwd packages/tree-sitter-languages languages:hydrate
cd bench/compare
bun install --frozen-lockfile
bunx playwright install chromium
bun run test
bun run build
bun run bench --output ./results
node summarize.mjs ./results/experiment.json
```

The Singapore build resolves its package export map to checkout source. This
avoids a dependency on prebuilt workspace output and lets Vite bundle module
workers with the application. It uses the same public entry points a consumer
imports.

On a host with a heavy-job scheduler, run the build as a build job and the
experiment as a browser job. The scheduler is optional and has no dependency
inside the committed scripts. Use its quiet-measurement mode when available.
Set `PLAYWRIGHT_BROWSERS_PATH` only if your host uses a shared browser cache.
Record the operator-observed measurement condition with `--condition quiet` or
`--condition noisy`. The default is `unspecified`; the script does not infer
machine quietness. Retain the scheduler receipt when one is available.

The server binds an OS-assigned free port on `127.0.0.1` and stops in `finally`.
No account, provider or external network service participates in a run.

## Options

### Compare TypeScript highlighting

The default build includes three Singapore configurations. Select `singapore`
for Tree-sitter, `preview` for a TypeScript lexer followed by Tree-sitter, or
`lexer` for the TypeScript scanner alone. The two lexical entries use
`createLexicalHighlighter([typescript])`. A four-way run reverses the list
on alternate rounds so each Singapore setup goes before CodeMirror in half
of its pairs. See the [January results](../../docs/performance/full-editor-2027-01-01/README.md).

```sh
bun run bench --editors singapore,preview,lexer,codemirror --sizes 10KB,200KB,1,10,100 \
  --repetitions 8 --keys 8 --scroll-frames 10 --output ./results/colors
node summarize.mjs ./results/colors/experiment.json
```

`10KB` and `200KB` mean 10,000 and 200,000 ASCII bytes. Bare numbers are
MiB. A run including 10 KB defaults to ten 200 px steps, the most that fit
without hitting the end. Use the repeated fixture for those scroll runs.

### Browser API bundle sizes

Build the workspace packages and run the size comparison from the repository root.

```sh
bun run build --filter='./packages/*'
node bench/compare/editor-api.mjs > editor-api-sizes.json
```

The comparison bundles the public imports in the [setup list](editor-api.mjs)
independently. It uses the built workspace packages for production entries and
imports the historical fixed-row control from its benchmark directory. It reports
raw, gzip and Brotli bytes for every emitted asset, including lazy workers and
grammars. Each asset is compressed separately. The module list uses Vite's
`renderedLength` to show what stayed in each build. These lengths precede final
compression and cannot be added to estimate download size.

### Modular editor and presets

The modular build produces four entries for Singapore and CodeMirror 6.
The default build keeps the original three-editor comparison. Each build writes
its own manifest to `dist`. Rebuild when switching between the two groups.

```sh
bun run build --modular
bun run bench --base --repetitions 4 --output ./results/base
bun run bench --setup --repetitions 4 --output ./results/setup
bun run bench --base --corpus realistic --repetitions 4 --output ./results/varied
bun run bench --base --corpus mixed --repetitions 4 --output ./results/mixed
node summarize.mjs ./results/base/experiment.json
node summarize.mjs ./results/setup/experiment.json
node summarize.mjs ./results/varied/experiment.json
node summarize.mjs ./results/mixed/experiment.json
```

- `--base` compares the [fixed-row control](../../packages/editor/bench/fixedRows/README.md)
  with `EditorView` and `EditorState`. Both can load plugins. Neither receives any.
  The control reproduces the historical comparison. The default build measures the production editor.
- `--setup` enables the two benchmark presets. The fixed-row control adds line numbers,
  folding, multiple cursors and shortcuts. CodeMirror also includes search,
  bracket matching, completion and other extensions. The runner checks for line
  numbers on both editors when the preset is selected, and their absence otherwise.
- Both modes use plain text. The default fixture repeats one declaration with
  equally spaced newlines. The `realistic` fixture repeats a short function with
  different line lengths. The `mixed` fixture chooses from 96 declarations
  with different widths using a seeded generator. It checks how much of a
  result depends on the same line widths recurring. All three are synthetic.

### Random position lookups

The optional Node diagnostic isolates line lookup from browser layout. It uses
the 100 MiB repeated and mixed fixtures. It compares the merged text buffer,
the current one and CodeMirror's `Text`. Build all three with the same Bun
settings. Run from `bench/compare` in a clone containing the December 26
baseline commit.

```sh
mkdir -p results/lookup/merged
git -C ../.. archive dd46c56d4:packages/textbuffer/src | tar -xf - -C results/lookup/merged
bun build ./results/lookup/merged/index.ts --format esm --target node --minify --outfile results/lookup/merged.mjs
bun build ../../packages/textbuffer/src/index.ts --format esm --target node --minify --outfile results/lookup/candidate.mjs
bun build ./node_modules/@codemirror/state/dist/index.js --format esm --target node --minify --outfile results/lookup/codemirror.mjs
node --expose-gc positions.mjs results/lookup/merged.mjs results/lookup/candidate.mjs \
  results/lookup/codemirror.mjs >results/lookup/positions.json
```

For each fixture, six repetitions cycle through all six engine orders. Each
sample creates a fresh document, converts 5,000 seeded offsets to positions
and back, then resolves 100,000 consecutive line starts. Every offset must
round-trip and all engines must return identical points and line starts.
Setup, explicit garbage collection and checks are outside the clocks. The
Singapore-only byte count covers the typed arrays of the original line index.
It excludes the input string, JavaScript objects and all other storage.

### Original browser entries

To compare the two browser editors without a parser, run the core builds on
the same TypeScript text as plain text. Singapore mounts the full
`@singapore-editor/dom` editor with no plugins
and CodeMirror mounts `EditorView` without `basicSetup` or language extensions.
Use a separate output directory for each configuration.

```sh
bun run bench --core --editors singapore,codemirror --repetitions 4 --output ./results/core
node summarize.mjs ./results/core/experiment.json
```

The default variant enables TypeScript. In plain text modes, `firstFrameMs` still
measures opening the file and `openMs` is null because no syntax colors are
expected. Both modes report time from keydown to the observed edit alongside
time to the subsequent frame callbacks. The observation includes scheduling
and DOM work. Differences between modes include any extensions enabled with
the language, so they cannot isolate parser speed.

```sh
# A bounded smoke check.
bun run bench --sizes 1 --repetitions 1 --keys 5 --scroll-frames 30 --output ./results/smoke

# A positive control with 120 ms of extra work before the editor handles each key.
bun run bench --sizes 1 --repetitions 1 --keys 10 --delay-ms 120 --output ./results/control

# Supply an installed Chromium instead of Playwright's cached build.
bun run bench --executable-path /path/to/chromium --output ./results/custom
```

The default scan is 1, 10, 50, 100 and 200 MiB, three repetitions, 40 keys per
location and 120 scroll frames. `--timeout` bounds each complete sample in
milliseconds, including open, heap collection, typing and scroll. The default
is 60,000 ms. A timeout closes the browser and starts a new one for the next
sample. Failures remain in the JSON. If a host stops the overall process, rerun
with `--resume` and the same options to continue missing sample identities. The
runner rejects changed source, browser, machine, configuration or served-build hashes.
It hashes every file in the selected set of served editor builds, including HTML, CSS, workers
and lazy assets, and also compares the minimal-bundle manifest. This detects rebuilt
product code even when Git HEAD, package versions and lockfiles stay unchanged.
Earlier runs without recorded served-build hashes cannot resume. Completed
failures remain recorded and are never silently replaced. The largest successful size is a bound on
this scan, not an absolute limit for an editor.

Lists of two or three editors rotate through all positions. Use multiples of two
repetitions for a pair or three for the full set. Each sample gets a fresh
browser context. Module loading and fixture generation finish before the open
clock starts. The browser uses the same pure fixture module as the Node-side
identity calculation. Only the size crosses Playwright's channel, keeping large
files below Chromium's DevTools message-size limit.

## Profile highlighted open

```sh
bun run build
bun run bench --profile-open --open-only --sizes 1,10,200 --repetitions 3 \
  --condition noisy --timeout 180000 --output ./results/open-profile
node summarize-open.mjs ./results/open-profile/experiment.json
# Compare a repeated diagnostic matrix against its baseline.
node summarize-open.mjs ./results/open-profile-after/experiment.json \
  --compare ./results/open-profile/experiment.json
```

This diagnostic run uses the same mount code, fixture, geometry checks and
30-second visible-highlighting deadline as the comparison. It skips typing and scroll, and collects post-GC heaps after complete output proof. Every attempt saves an open trace,
including visible-highlighting deadline failures. A whole-sample timeout can
still interrupt trace collection and fails profile verification.

The trace includes main-thread work, frame markers and V8 CPU samples. An
opt-in page probe records Singapore's existing worker phase timings, request
round trips, initial source chunk size and synchronous `postMessage` time.
It records requested asset paths and enables the editor performance diagnostics.
Omit `--open-only` to also save diagnostics for each key in the raw typing records. The probe keeps
message metadata and preserves worker send arguments. It distinguishes the
opening prefix from a full reset. `sourcePostMs` sums observed reset posts,
`sourcePostMaxMs` is the largest single post, and `sourceResetMs` stays
unknown until the last part's reply. A profile can end before then. Compare
`sourceCodeUnits` with `sourceTotalUnits` to see how much was sent.
Document text stays out
of the message records.

Open markers delimit mount, the first frame opportunity, the first detected
syntax and the settled frame opportunity. `mainWorkMs` unions nested script,
event, style, layout and paint spans on the marked renderer thread.
`mainRenderingMs` is the rendering subset. These named spans are a subtotal;
the DevTools-evaluated constructor is not covered by a script span in these
traces. Its wall time is recorded separately by the mount marker.
`structuralApplyMs` measures the first main-thread application of structural
syntax, including mounted token-range painting. Worker phase durations are nested
inside request round trips, so adding both would count work twice. A round trip
includes queueing, serialization, worker execution and delivery. It cannot
isolate transfer latency.

These are instrumented experiments. The comparison summarizer rejects them;
use `summarize-open.mjs`. They do not replace the uninstrumented comparison
matrix or establish a performance improvement. `--compare` checks identical fixture,
configuration, browser, machine, package versions and competitor bundle identities
before reporting diagnostic median differences. Failed groups retain null timings.

## Measurements and differences

- Every browser page uses the same ASCII TypeScript fixture, viewport, DPR,
  14 px monospace font, 20 px line height and wrapping off. The runner verifies
  computed visible-text font metrics, host dimensions, the actual scroll viewport
  and a bounded rendered-row pool. The flex-column host gives Singapore's flex
  child a definite height. Singapore imports its
  public base stylesheet. Each editor uses its default palette. The fixture repeats
  short TypeScript declarations. Its exact byte count, line count and SHA-256
  are in the output. The JSON records sizes in MiB, including fractional MiB for the KB fixtures.
- Singapore uses its `typeScript()` Tree-sitter plugin and CSS Custom
  Highlights. Monaco uses its TypeScript Monarch tokenizer. CodeMirror uses
  `basicSetup` and its Lezer TypeScript language mode. Language servers,
  diagnostic UI and semantic tokens are absent in all three. Singapore's worker
  still computes structural errors, brackets and folds.
- Monaco's `largeFileOptimizations` is explicitly off to preserve lexical
  highlighting. Its minimap, gutter, folding and current-line tint are off.
  CodeMirror's `basicSetup` retains its other default features, with the
  gutters hidden by CSS. Singapore keeps its core defaults and has no gutter
  plugin. The editors therefore have different supporting feature sets.
- The open clock starts before construction. `mountedMs` ends after synchronous
  setup. The first callback checks for color before paint. The next callback
  timestamps the preceding frame opportunity. A color present on the first
  pass shares `firstFrameMs`. `highlightedFrameMs` records first color and
  `finalFrameMs` records the settled viewport. Singapore must report
  `initialHighlightStatus === 'painted'` for settlement. While the worker
  loads, the lexer can supply colors that change later. CodeMirror uses the
  first visible Lezer token for both clocks.
- In Singapore and CodeMirror the probe intersects a nonblank text range
  with the editor viewport and compares its computed foreground with the
  underlying row text. It reads CSS Custom Highlights for Singapore and
  language spans for CodeMirror. Monaco uses its token class check. No clock
  verifies every row, physical presentation or a whole-document parse.
- Typing sends trusted Playwright `q` presses at the end and `z` presses in the middle. A capture
  listener reads the key event timestamp for the clock; a MutationObserver waits for document length
  to grow; two subsequent animation-frame callbacks end it. Each sample
  checks the full growing letter sequence in rendered text and the exact inserted text. This is an
  input-to-frame opportunity proxy that includes observer scheduling and
  frame quantization. Headless Chrome cannot prove physical presentation.
  Event Timing entries with the browser's minimum 16 ms threshold remain in
  the raw samples, including processing timestamps. Keys below that
  threshold have no Event Timing record.
- Highlight readiness is checked at initial open. Later typing and scrolling
  keep TypeScript enabled but do not wait for completed highlighting in newly
  visited viewports or after each edit.
- Scroll advances 200 px per frame for 120 frames, about 1,200 text lines.
  CDP captures main-thread script, microtask, event, layout, style and paint
  spans. The reducer clips them to each measured frame and unions overlaps
  so nested events count once. Compositor, raster-thread and worker CPU are
  outside this frame-work metric. Frame intervals are reported separately.
- Heap collection runs after a one-second settling interval and forced GC.
  It sums the renderer and dedicated-worker V8 `usedSize` values and reports
  them separately in the raw data. `backingStorageSize` is also retained.
  This is JavaScript heap, not process RSS or total memory. WASM linear
  memory and DOM/GPU allocations must not be inferred from this number.
- Bundle measurements use separate minimal entries with no observation code.
  Singapore core imports `Editor` from `@singapore-editor/dom`. TypeScript adds `typeScript()`.
  CodeMirror core mounts `EditorView` with `EditorState`; TypeScript adds
  `basicSetup` and `javascript({ typescript: true })`. Monaco mounts
  `editor.api`, an editor worker and, for TypeScript, its lexical tokenizer.
  Vite emits production ES2023 code with no source maps or inline assets.
  The `initial` column follows static imports and their styles from the minimal
  entry. It excludes lazy chunks, even if opening TypeScript requests them.
  The totals sum each emitted asset compressed independently with gzip
  level 9 or Brotli's default quality 11. CSS, workers, fonts, grammar WASM
  and lazy chunks all count. This is the complete emitted deployment, which
  can exceed the bytes fetched for the first viewport. File sizes and hashes
  are retained, so lazy assets can be inspected separately.

The fixture does not cover a one-megabyte line, mixed languages, many unique
identifiers, diagnostics, completions, search or multiple cursors. A win here
is a win on this fixture and setup. It is not an editor-wide ranking.

## Evidence

The runner writes raw samples, screenshots and representative 1 and 10 MiB scroll
traces. `summarize.mjs` verifies complete sample accounting and requires usable
1 MiB baseline rows for every editor. Larger failures require a retained error
and remain measured outcomes. It pools
keystrokes across usable repetitions and uses nearest-rank p50/p95. Open and
heap columns use the median of repetitions. Failures remain separate.

The committed experiment and its interpretation are in
[the performance document](https://github.com/ShaulLavo/singapore/blob/main/docs/performance/browser-compare-2026-10-08.md).

## Whole-document diagnostic

The full-document mode selects Singapore's existing `resultMode: full` path at
build time. It parses the entire source, discovers injections, runs the highlight
and structural queries over every tree, packs every token and constructs the
main-thread store before accepting a highlighted frame. It preserves the normal
virtualized renderer. The build-only transform lives in `full-document.mjs`;
shipping package source stays unchanged.

```sh
bun run build:full
bun run bench:full --condition noisy --repetitions 3 --timeout 180000 --output ./results/full
node summarize-open.mjs ./results/full/experiment.json
# Optional native control. Supply a checkout of the runtime revision recorded by the package.
node full-document.mjs --native <tree-sitter-source-checkout> ./results/full
```

The runner rejects a build/run mode mismatch, range queries, parse-only work,
degraded phases and a result covering less than the full fixture. Source-transform
tests fail when instrumentation targets drift. Worker and page clocks use
`performance.timeOrigin + performance.now()` to compare absolute timestamps;
their time origins can differ. Outbound time includes structured cloning,
delivery and scheduling; inbound time includes reply cloning, delivery and
scheduling. These are boundary delays, not isolated memory-copy measurements.
`sourcePostMs` sums the synchronous reset posts, and `sourcePostMaxMs` measures
the longest individual post.
`tokenStoreMs` measures `EditorTokenStore.fromPacked`; structural apply includes
other main-thread work. Worker phases nest inside parse/query totals. Do not sum
nested phases or combine medians into an invented end-to-end clock.

CodeMirror's reference explicitly parses the same whole string with Lezer and
walks the full tree with `highlightTree`. Monaco's reference uses
`editor.tokenize` over the whole string with its TypeScript Monarch grammar.
It does not use TextMate. These synchronous reference clocks exclude rendering,
and both run before their first-frame clock in full-document mode. Singapore's
first frame may contain plain text while its worker runs; its highlighted frame
requires the full result. These first-frame clocks are different milestones.
Neither competitor reference includes Singapore's folds, brackets or injection
work, so the reference clocks establish no editor-speed ranking.

The native control compiles the supplied runtime source and installed TypeScript
0.23.2 grammar with `cc -O3`, creates a fresh parser/tree each time and verifies the
root covers all input bytes. File I/O and compilation are outside parse time.
The native input is contiguous UTF-8; browser input is UTF-16 through piece-table
callbacks. Even at the same runtime commit, the ratio includes encoding and input
adapter costs. Retain native JSON, browser JSON/traces, compiler, fixture hash,
served-build hashes and scheduling receipts. Use quiet paired runs before making
a performance claim. The repeated fixture has duplicate declarations and ends
inside a comment. It measures syntax work, not TypeScript type checking.

### Qualification controls

`--editors singapore` runs only Singapore. `--theme` selects `palette` (default
built-in palette) or `vscode` (imported VS Code theme on Singapore's unified
Tree-sitter path; requires `--editors singapore`). `--corpus` selects `repeated`,
`realistic`, `long-line`, `unicode`, `malformed`, `injected`, `dense-injected`,
`dense-recovery`, `html` or `markdown`.
Each corpus has exactly the requested number of UTF-16 code units. Unicode can
occupy more UTF-8 bytes. Fixture identities record both lengths, line count and
SHA-256. The injected fixtures place JSDoc, regex, JS/CSS and nested fenced HTML
before a deterministic body. The two dense corpora repeat complete JSDoc/regex
pairs and pad the final block with spaces. Their layer count grows with size.
`dense-injected` uses a grammar-valid description; `dense-recovery` retains the
upstream grammar recovery records for the bare comment. Both require every
expected child layer and injection record. The grammar-valid control requires
zero syntax errors.

```sh
bun run build:full
bun run smoke:full --output ./results/smoke
bun run bench:full --editors singapore --condition quiet --repetitions 5 --timeout 60000 --output ./results/cold
bun run bench:full --editors singapore --warm --condition quiet --repetitions 5 --timeout 60000 --output ./results/warm
bun run smoke:full --corpus injected --output ./results/injected
bun run smoke:full --corpus dense-injected --lifecycle --timeout 180000 --output ./results/lifecycle
```

Use the execution host's quiet scheduler for commands labelled `quiet`. The warm
control retains a separately opened 1 MiB editor to keep its runtime alive. The
measured editor has a fresh document and tree. Warm-control memory includes the
retained editor. A new browser context remains the cold control.

After the settled frame, `output-proof.mjs` hashes the complete token stream with
canonical style IDs, its style palette and structural output. It records first
and final token offsets. Hashing stays outside the open clock. Repetitions must
have identical token counts, styles, structure and layer coverage. The repeated
10 MiB fixture must produce exactly 1,198,376 tokens. The root tree must end at the
full UTF-16 length. Every discovered layer reports its root bounds and included
ranges. Mixed-language controls require their expected languages. Missing
languages, exceeded query limits, degraded replies and missing tail tokens fail
qualification. An opaque resolver without a root-tree coverage probe also fails;
its result must not become a qualified timing by inference from request bounds.

`mode.json` retains a source fingerprint, and the runner rejects a stale build.
Raw results record tracked source changes, transform identity, served WASM and
bundle hashes, post-open main/worker heaps, committed WASM memory and the largest
main-thread task. Linux additionally records process RSS and each process's
lifetime RSS high-water mark. Summing high-water marks gives an upper bound,
not the simultaneous peak. Other systems retain process IDs and CPU time with
RSS fields marked unavailable. Browser smoke reports timings without CI latency
budgets. Its exact-output and coverage assertions are gating.

`--lifecycle` runs separate post-open controls through the simple Editor API.
It retains four immutable text snapshots across three edits, verifies that
round-trip edits restore the original complete output, opens two additional
dense documents, supersedes a dispatched dense parse and checks its cancellation
reply, then disposes the extra documents. Worker retention must return to the
active document's baseline, including its cached edit snapshots. The probe
records explicit worker terminations and fences every remaining live worker.
Full edit
replies are checked against actual root bounds; their legacy response shape can
omit the analysis marker. Startup replies must explicitly declare full analysis.
Lifecycle work stays outside the open clock and has a separate memory series.

Worker idle-fence inspections report live documents, snapshots and tree handles,
shared parser resources, committed WASM capacity and unmeasured resource kinds.
They do not estimate allocator-live bytes. Linux RSS sampling runs every 100 ms
against the browser process IDs observed before the measurement. The recorded
peak is the largest simultaneous sum observed, with raw samples and actual gaps.
It can miss a shorter peak or a newly spawned process, and shared pages count in
each process's RSS. Keep the execution host's whole-job peak-memory receipt with
the evidence. That receipt includes browser, controller and diagnostic overhead
for the entire batch. Heap collection, hashing and retention inspection happen
after the measured highlighted frame.

### Diagnostic memory ownership

The open probe retains one latest reply until its complete output is hashed,
then releases its packed tokens and structural records. A monotonic reply
counter settles edits without accumulating old payloads. Proofs and request
metadata remain part of the diagnostic cost. Linux RSS/high-water readers
accept tab-separated status fields; unavailable readings remain null.

The lifecycle gate restores worker/document/snapshot identities, snapshot and
tree counts, and source read/pin/unit counts after extra editors are disposed.
Committed WASM capacity may stay allocated. Post-disposal JavaScript heap and
process RSS/high-water observations are recorded separately from the sampled
lifecycle peak. Historical pre-correction memory evidence stays available and
is marked as superseded; its timing baseline and output proofs are unchanged.
