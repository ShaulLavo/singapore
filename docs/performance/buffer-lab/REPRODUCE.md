# Reproduce the buffer lab

## Check archived data

Run `bun run verify:samples` from this directory. It checks archived process blocks, paired outputs, replay digests, trial counts, and the profiling files. It audits 624 initial observations, 1,690 additional buffer and control observations, 2,557 command-study records and 672 browser actions. These have different units and should never be pooled into a single score. It requires Node 26 and Bun. It does not download traces, generate a build or time any code. To check exact files, run `shasum -a 256 -c SHA256SUMS` here.

## Prepare fresh trials

Use Bun 1.4.4 and Node 26.12 in a full repository checkout. Run `bun install --frozen-lockfile` at the repository root before the temporary package test or the reference-engine comparisons. From here the [extractor](extract.mjs) reads the pinned Git blobs. The two production inputs are the [precision fix](https://github.com/ShaulLavo/singapore/pull/329) and [local relabelling](https://github.com/ShaulLavo/singapore/pull/330) on the same base. One historical benchmark revision supplies the landing helpers and the original adapter. Later PR changes do not silently change this control.

If a shallow clone lacks the inputs, fetch their exact commits from the upstream remote before extraction. The lab expects the parent of both production commits to be available.

```sh
git fetch --depth=2 origin \
  ca1fe9eae1bb5cc769bdc2c9c503720ce05833ad \
  f64d6f3ec380c06f21acf95d70efb362e94f83ee \
  b9340d3885653764c348ec037b1c5c2599cc98b0
```

Use new paths for new runs. The launchers refuse to overwrite evidence. Generated modules and downloaded fixtures live in the ignored `.gen` and `.input` directories. For the original screening matrix use the following commands.

```sh
bun run extract
bun run test:matrix
taskset -c 4,6,8,10 bun run final
taskset -c 4,6,8,10 bun run followup
bun run report primary.jsonl jsc.jsonl stress.jsonl adaptive.jsonl matched.jsonl
bun run report
```

These Linux commands assume the specified CPUs are available. Select an equivalent set of physical cores on other machines. The last command validates and summarizes the archived JSONL records. The first line of each initial screening file identifies its build, CPU, runtime, scenario set and variants. Each remaining record is a fresh process, with timestamps and 1/5/15 minute load averages. In the report output CPU, wall and collection times are milliseconds and per-call quantiles are microseconds. The final columns give median paired percentage change, min and max, then how many pairs were lower. Ignore ratios with tiny or negative memory baselines. A single call has no meaningful tail.

## Screening and profiling

The following replay the design comparisons with the final harness. Earlier runs predate some refactors, the cold representation and optional fast path. The raw file headers include the build hashes at measurement time. The first query smoke run used 30,000 queries, the final runs use 12,000. The final implementation is the one to use for new trials.

```sh
bun run prepare:lab
bun run bench screen.jsonl avl,b:obj:8:8,b:obj:16:8,b:obj:32:16,b:f64:16:8,b:num:16:8,binary:obj:16:8,binary:f64:16:8,b:obj:16:8:copy typing,random,medium,source,eight-cursors,typing-history 2
bun run bench policy.jsonl avl,b:obj:16:8,avl-full,b-full:obj:16:8 hot,fixed-cursors 6
bun run bench refine.jsonl avl,b:obj:16:8,b:obj:16:8::fast,b:obj:32:16::fast,b:num:32:16::fast,binary:obj:16:8::fast typing,typing-history,random 4
bun run bench build.jsonl avl,avl-bulk,b:obj:32:16::fast,b-bulk:obj:32:16::fast,b-bulk:num:32:16::fast,b:obj:32:16:copy:fast medium 6
PACK=obj WIDTH=16 FAN=8 node profile.mjs page medium profile-medium
PACK=obj WIDTH=16 FAN=8 node profile.mjs page typing profile-typing
PACK=obj WIDTH=16 FAN=8 node profile.mjs page random profile-random
node profile.mjs avl medium profile-avl
```

The layout field is `kind:packing:width:fanout:copy:fast`. An empty copy flag enables epoch reuse. Use `b` for B+, `binary` for blocked AVL and `avl` for production. Packing can be `obj` for Piece references, `num` for a flat JavaScript array of numbers or `f64` for fixed-capacity Float64Array. The optional suffixes `-full`, `-bulk` and `-cold-bulk` select the full repair policy, bottom-up original-file builder and sealed builder respectively. The last uses objects for ordinary edits and always enables incremental coalescing and reuse. Run the adaptive variant only through the follow-up script. The compact representation supports ordinary nonempty Pieces with 32-bit fields and a double order, falling back to objects on overflow.

Run the final script before the follow-up in a fresh directory. The latter writes ignored helper modules in this directory. Neither run needs the editor build. Copy the directory together with the extracted inputs to a runner where the Git objects are absent.

After the follow-up, run `taskset -c 4,6,8,10 sh followup/recheck.sh` for the shared AVL callback and distributed edit controls. Run `bun run counts` for un-timed ownership counts. The [counter script](followup/counters.mjs) instruments separate generated copies. The counts are deterministic and exclude newly allocated nodes that never passed through the ownership check.

The numeric finalist was rechecked with `taskset -c 4,6,8,10 node follow-run.mjs numeric.jsonl avl,b-bulk:num:32:16::fast eight-cursors,age,age-history,queries 6`. Run `node followup/verify.mjs` to verify archived block completeness, seed and order balance, counts and profile integrity in addition to the report's digest and query checks.

## Construction and real traces

The recorded sessions are optional external test inputs. To run them, use `bun run recorded:fetch`. It downloads only the four named gzip files from a [pinned revision](https://github.com/josephg/editing-traces/tree/762fa6c51605c88a05ebe5c4b9d4540caca30b97/sequential_traces) into the ignored input directory and verifies their checksums. The traces are data and never executed. The recorded, lifecycle and range runners below use them. The archived result audit, synthetic runs and test suites do not.

Install the workspace dependencies before the temporary package suite. Run this from the lab directory. The test suite writes only to a new temporary directory and removes it after Vitest exits. The extended measurements use new output filenames outside the archived subdirectories. Each runner refuses to replace a result.

```sh
bun run extract
bun run test:comparisons
bun run prepare:comparisons
bun run recorded:fetch
node ranked/run.mjs ranks.jsonl dense,sparse,edited,second,large avl,avl-bulk,page-cold-bulk,avl-ranked,avl-slab,page-ranked 6
node ranked/run.mjs continued.jsonl ranges,scattered avl,avl-ranked,avl-slab,page-ranked 8
node recorded/run.mjs sessions.jsonl node 6
SORT_REPAIRS=1 node recorded/run.mjs canonical.jsonl node 6 seph-blog1,automerge-paper avl,small
node lifecycle/run.mjs maintenance.jsonl 6 rustcode,sveltecomponent,scattered,seph-blog1
node scans/run.mjs scans.jsonl 6
node crossover/run.mjs thresholds.jsonl 8
node crossover/run.mjs holdout.jsonl 8 holdout
node crossover/run.mjs source-intel.jsonl 8 source
node audit.mjs ranks.jsonl continued.jsonl sessions.jsonl canonical.jsonl maintenance.jsonl scans.jsonl thresholds.jsonl holdout.jsonl source-intel.jsonl
```

The Pi runs use the following scripts with the same generated modules and verified external data. On Linux the ARM runs used a single core and Bun 1.4.4. The earlier x64 VM ran Node 26.12.0 pinned to one virtual CPU. The Intel PC used that Node version with `taskset -c 0,2,12,14` for construction, continued editing, maintenance and the final TypeScript cutoff run. Raw headers and timestamps describe each separate experiment. CPU time includes work by the runtime's helper threads. Use paired comparisons within a host.

```sh
bun ranked/run.mjs arm-batch.jsonl dense,edited,second avl,avl-ranked,page-ranked 6 bun
bun recorded/run.mjs arm.jsonl bun 6 sveltecomponent,rustcode avl,small,wide,repeat,ranked,numeric
bun crossover/run.mjs arm-holdout.jsonl 8 holdout
bun crossover/run.mjs source-arm.jsonl 8 source
bun crossover/run.mjs source-arm.jsonl 8 source
```

## Version notes

The result records identify trials as run. Later readability changes extracted the page traversal helpers and simplified array construction in the driver. The [source patch](samples/measurement-source.patch.gz) restores those measurement-time expressions in a disposable copy. From the repository root, use `gzip -dc docs/performance/buffer-lab/samples/measurement-source.patch.gz | git apply --directory=docs/performance/buffer-lab` there. This step is optional. Early screens used the harness at different stages of development, and hashes of generated modules and runner files can change with formatting, added experiments and generated helpers. CPU profiles use a generic path for the temporary runner directory.

The broad eligibility condition in [the experimental batch implementation](ranked/batch.mjs) lets the benchmark deliberately rebuild fragmented documents. The [cutoff worker](crossover/worker.mjs) can also bypass the minimum size for calibration. The [temporary package test](ranked/package-test.mjs) installs the narrower [dispatch](ranked/dispatch.mjs) in a disposable source copy and runs the package's own Vitest script. This is runtime integration evidence. It does not produce a release build or a production TypeScript implementation of the candidate.

## Latest-text controls

After installing the workspace and preparing the lab and the four trace inputs, run these commands from the lab directory.

```sh
bun run --cwd ../../../packages/textbuffer bench:prepare
bun run test:deletion
node controls/run.mjs reference.jsonl 6
node audit.mjs reference.jsonl
```

The [control report](controls/README.md) explains which guarantees differ. For the integration runs see [the command replay](commands/README.md#recapture-the-command-workload) and [the browser substitution test](browser/README.md#reproduce).
