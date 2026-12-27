# Packed B+ tree versus persistent AVL

The [follow-up study](buffer-lab/README.md) changes the bulk result. It
compares an improved B+ tree with AVL after both order fixes. It also tests
direct construction on both layouts and replays recorded sessions. This page
preserves the original control and the limitations of that first prototype.

**First result.** Packed leaves roughly halved retained
storage at 1.2 million pieces, and collecting the live tree took less time.
Building that tree took 3.29 s versus 2.08 s. All six pairs showed higher
replace-all CPU and wall time and higher ordinary typing p99 with this
prototype. For a workload dominated by large, fragmented snapshots the
space saving merits another experiment, ideally with page reuse within
a batch.

## Results on 2026-12-27

[Raw samples](packed-piece-bplus.json.gz) were collected on an Intel Core
i7-14700K, Linux x64 7.2.15-4-omarchy, Node 26.12.0, V8 14.6.202.34-node.39.
The shared runner allowed concurrent jobs. Both engines ran on the same
four logical CPUs (4, 6, 8, 10). Scheduling, JIT and GC add noise, so small
differences in these synthetic samples are inconclusive. CPU time includes
background threads and can exceed wall time.

Every pair of numbers below reads **AVL / packed**. Each cell takes the
median of six process-level observations per implementation. For p99,
first take the nearest-rank percentile across individual timed calls in each
process. Replace-all is a single transaction, so only its total is shown.

| Workload           | Wall ms           | CPU ms            | p50 µs        | p99 µs          | p99 µs excluding relabel calls |
| ------------------ | ----------------- | ----------------- | ------------- | --------------- | ------------------------------ |
| typing             | 14.52 / 31.58     | 32.03 / 58.80     | 0.33 / 0.88   | 1.90 / 5.64     | 1.90 / 5.64                    |
| typing-history     | 33.51 / 37.42     | 60.47 / 78.28     | 0.48 / 0.93   | 3.95 / 4.89     | 3.95 / 4.89                    |
| random             | 60.03 / 54.81     | 109.88 / 96.30    | 6.33 / 6.54   | 30.12 / 29.13   | 30.12 / 29.13                  |
| eight-cursors      | 58.66 / 66.54     | 92.49 / 111.39    | 44.79 / 50.12 | 155.52 / 170.26 | 155.52 / 170.26                |
| fixed-cursors      | 9.03 / 13.27      | 16.88 / 21.81     | 19.77 / 30.18 | 541.80 / 684.58 | 122.97 / 266.01                |
| replace-all        | 2078.06 / 3292.95 | 3362.62 / 4888.18 | —             | —               | —                              |
| fragmented         | 48.64 / 66.10     | 81.83 / 93.37     | 1.21 / 1.61   | 3.19 / 7.38     | 3.19 / 7.38                    |
| fragmented-history | 58.81 / 76.76     | 116.14 / 160.07   | 0.99 / 1.57   | 2.60 / 6.06     | 2.60 / 6.06                    |

The timing windows for all four typing workloads had **zero relabels**.
Both engines relabelled once in random, eight-cursors and replace-all,
and six times in fixed-cursors. For random, subtracting the duration of
the one affected call from each run before taking medians leaves
51.57 / 51.58 ms. For eight-cursors that leaves 56.65 / 65.30 ms. In
fixed-cursors the six calls accounted for 2.74 / 3.00 ms in total and
strongly affected p99. Replace-all includes a full relabel as part of the
only call. Its timing cannot separate that work from the edits.

| Workload           | Retained MiB    | Of which ArrayBuffers MiB | Forced GC ms  | Longest natural GC ms | Sum of natural GC ms |
| ------------------ | --------------- | ------------------------- | ------------- | --------------------- | -------------------- |
| typing             | 0.71 / 0.71     | 0.01 / 0.01               | 5.96 / 4.69   | 0.88 / 1.08           | 2.64 / 4.02          |
| typing-history     | 9.64 / 15.45    | 0.01 / 2.88               | 6.81 / 10.10  | 6.92 / 2.75           | 13.34 / 7.63         |
| random             | 4.47 / 1.78     | 0.01 / 0.71               | 6.07 / 4.53   | 2.57 / 1.38           | 6.48 / 4.04          |
| eight-cursors      | 4.41 / 1.76     | 0.01 / 0.71               | 7.11 / 4.56   | 2.75 / 3.37           | 2.75 / 9.21          |
| fixed-cursors      | 0.52 / 0.33     | 0.01 / 0.10               | 4.71 / 4.59   | 0.00 / 1.50           | 0.00 / 1.50          |
| replace-all        | 250.38 / 126.65 | 0.03 / 54.96              | 93.19 / 39.02 | 206.32 / 132.95       | 746.58 / 855.41      |
| fragmented         | 63.04 / 32.24   | 0.03 / 13.76              | 27.66 / 20.52 | 7.90 / 8.45           | 11.92 / 16.43        |
| fragmented-history | 105.34 / 79.18  | 0.03 / 22.98              | 34.90 / 23.73 | 14.49 / 16.43         | 31.85 / 33.41        |

Replace-all left 1,200,000 pieces including 400,000 tombstones and 400,000
indexed buffers in each tree. Packed leaves cut the longest natural GC
event, but raised the median number of observed events from 55 to 97.
The sum of event durations increased too.

Subtracting latest-only retained bytes from history bytes and dividing
by 20,000 gives approximately **468 / 773 bytes per key** in ordinary
typing and **2,218 / 2,461 bytes per key** after fragmentation. Both layouts
ended ordinary typing with four pieces. With 300,002 pieces the smaller
packed starting tree still outweighed the extra cost of retained edits.

## What changed

The [heap study](piece-heap-cost.md) found a large object graph after replace-all.
The [reverse-index study](e039-reverse-index-cost.md) predicted that wider pages
would increase retained path-copy bytes. This experiment measures both effects
with an editable, persistent [B+ tree](../../packages/textbuffer/bench/packed/tree.mjs).
Production storage and package exports are unchanged.

The baseline is `12fdc4c9191536cc7d142ac12f81a2d36fe91364`. The
[preparation script](../../packages/textbuffer/bench/packed/prepare.mjs) copies
the same emitted JavaScript twice, adds a counter at full normalization in both,
and substitutes the packed sequence tree in one copy. Both pay for the same
batch validation and sorting, buffer log, line indexes, snapshot epochs,
order allocation, reverse-index vector and split trees. Both keep tombstones,
coalesce typing into the newest chunk, and update the index once per batch.
Neither measured build included local relabelling or the precision fix.
On newer checkouts the benchmark keeps full relabelling in both copies
because local repair depends on AVL node layout. Both copies use the
checkout's order allocator. The results isolate the two layouts under
the same relabelling policy and do not measure the local repair optimization.

Each packed leaf stores up to 16 descriptors in an exact-length Float64Array.
Six doubles encode buffer, start, signed length, order, line breaks and first
line break. A negative length hides the text. Internal pages have up to 16
children. Both page kinds cache order bounds, visible and original lengths,
line breaks, piece count and minimum buffer id. An edit copies affected paths,
splitting overflows evenly. Equal leaf depth and half-full non-root pages
follow from splitting and keeping every deletion. The prototype allocates
temporary Piece objects at edit boundaries. It copies a page again if another
edit in the same batch reaches it. AVL can mutate nodes owned by that batch's
epoch. A full relabel also copies every packed page. These are costs of this
implementation, so the numbers cannot isolate fan-out alone.

## Reproduce

From the repository root with Bun 1.4.4 and Node 26, on Linux with the listed
CPUs available, run the following. Omit `taskset` on systems without it.

```sh
bun install --frozen-lockfile
cd packages/textbuffer
bun run bench:packed:check
bun run bench:packed smoke > /tmp/packed-smoke.json
taskset -c 4,6,8,10 bun run bench:packed standard > /tmp/packed.json
```

The [fixtures](../../packages/textbuffer/bench/packed/fixtures.mjs) use LF text
and UTF-16 offsets. Each standard sample runs in a new Node process with
`--expose-gc` after three smaller warm-ups at the same call site. Six pairs per
workload alternate the first engine. Seeds 7, 42 and 101 repeat in that order
so both orders see each seed. Only random edits and random cursors vary by seed.

| Workload                       | Timed API calls and setup                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| typing, typing-history         | Insert one `a` at a moving caret in the middle of 100,000 `abc def\n` lines, 20,000 times.                                           |
| random                         | 6,000 edits at random offsets in 10,000 such lines. Remove 0–11 units, clipped at the end, and insert 0–3 units, including newlines. |
| eight-cursors                  | 1,000 batches inserting `a` at eight distinct random offsets in the same size file.                                                  |
| fixed-cursors                  | 240 batches at eight moving carets initially 128 units apart. This deliberately exhausts order gaps.                                 |
| replace-all                    | One batch replacing every `x` in 400,000 copies of `\nx` with `y`.                                                                   |
| fragmented, fragmented-history | Set up 100,000 such replacements outside timing, then type 20,000 keys at the middle.                                                |

History runs keep every returned version alive through measurement and
validation. The others keep only the latest. The [worker](../../packages/textbuffer/bench/packed/worker.mjs)
times each batch call including history retention. One batch is one user edit.
Dividing the replace-all time by 400,000 would not measure tail latency.
Whole-loop wall and process CPU time include clocks, counters and natural GC.
For relabels, the worker records the total duration of calls that relabel,
including their other work, and a second p99 excluding those calls. This
exclusion cannot remove follow-on GC or changes in tree shape.

Retained bytes are the change in heapUsed plus arrayBuffers after two forced
collections on either side, including setup and indexes. The fixtures and
timing arrays exist before the baseline. Counting heap alone would omit the
packed descriptors. These deltas include runtime noise, especially for small
trees. Natural GC durations come from Node GC performance entries starting
inside the loop. Concurrent work can overlap them. Forced GC is the median
wall time of five further synchronous collections with the final roots live.
Neither metric measures browser frame loss.

## Correctness and scope

The [runner](../../packages/textbuffer/bench/packed/run.mjs) checks fixture
hashes, final descriptor digests including order and visibility, buffer and
piece counts, and full relabel counts for each pair. Every sample checks
the string oracle, visible length, line count, strictly increasing final
orders and indexed lookup of every inserted descriptor. History runs also
check the first, middle and penultimate saved versions. The
[differential tests](../../packages/textbuffer/bench/packed/tree.test.mjs)
exercise old branches, page sharing, page occupancy and summaries, full
relabels, large pastes, coalescing, cuts and deletion gaps. Both indexed
resolvers are checked against AVL's linear resolver for both biases.

The benchmark covers persistent single-user edits on text without surrogate
pairs. It does not implement surrogate repair, transient consumption,
compacted stand-ins, reclamation, authored character IDs, range readers,
line navigation or editor integration. Anchors are tested outside timing.
The experiment inherits the baseline's floating-point order limits. Matching
a finite trace does not prove safety for every insertion sequence.
