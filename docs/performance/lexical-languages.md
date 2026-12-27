# Lexical highlighting across languages

This report measures **built-in editor styles**. For the homepage and imported themes, see [VS Code foreground agreement](lexical-vscode.md).

Measured on 2026-12-27 against the built-in Tree-sitter palette on top of `12fdc4c91`. See [the plugin examples](../../packages/lexical/README.md) and [issue 156](https://github.com/ShaulLavo/singapore/issues/156).

On 503 files from 15 projects, the synchronous scanner matched **99.59%** of styled, non-whitespace UTF-16 units in the first 4,096 units of each file. The editor's eight-line block scanner matched **99.58%** in the same windows. Whole-file snippet scans matched **99.46%**. Use the worker for exact syntax, imported themes, embedded languages and structural features.

## What matched

The [reference](../../packages/lexical/bench/reference.ts) parses each complete document in Singapore's Tree-sitter worker. Both engines read the buffer's normalized text, including its handling of a leading byte-order mark and CRLF. The comparison counts a position if either engine styles it. A missing or extra style counts as a difference. It compares foreground, background, font style, weight and decoration, so adjacent runs of the same style can have different boundaries.

The window column uses `highlightLexical` on just the prefix. The viewport column gives the editor scanner a snapshot of the whole file and a request for the same prefix. The code column removes reference strings and comments from the window score. The whole-file column uses `highlightLexical` on the complete normalized text.

| Language |   Files |     Window |   Viewport |       Code | Whole file |
| -------- | ------: | ---------: | ---------: | ---------: | ---------: |
| Rust     |     160 |     99.25% |     99.25% |     98.85% |     99.06% |
| Python   |      40 |     99.99% |     99.99% |     99.96% |     99.96% |
| C        |      40 |     99.78% |     99.76% |     99.57% |     99.78% |
| Zig      |      40 |     99.79% |     99.79% |     99.73% |     99.90% |
| C++      |      40 |     99.59% |     99.59% |     98.87% |     99.44% |
| Go       |      40 |     99.37% |     99.37% |     98.87% |     99.37% |
| Java     |      40 |     99.94% |     99.94% |     99.90% |     99.86% |
| C#       |      40 |     99.28% |     99.28% |     98.93% |     99.28% |
| CSS      |      40 |     99.87% |     99.87% |     99.75% |     99.88% |
| JSON     |       7 |    100.00% |    100.00% |    100.00% |    100.00% |
| JSONC    |      16 |    100.00% |    100.00% |    100.00% |    100.00% |
| **All**  | **503** | **99.59%** | **99.58%** | **99.24%** | **99.46%** |

Totals weight each compared unit equally. Of 854,927 window units, the snippet path differed on 3,545 and the viewport path on 3,570. Excluding comments and strings left 461,435 units with 3,517 differences. Whole files had 7,519 differences across 1,380,018 units. The small JSON samples and the overrepresentation of Rust matter when interpreting the totals.

The default repository comparison also covered 274 TypeScript files (99.49% window agreement), 19 JavaScript files (99.18%) and seven TSX files (99.26%). The [browser fixtures](../../packages/lexical/test/fixtures/languages.ts) require exact agreement for each added language, both as a snippet and on mounted rows.

### Selection and follow-up checks

The scanner work used 971 earlier development cases. The [pinned corpus](../../packages/lexical/bench/corpus.json) started with 383 additional files from The Algorithms, Highlight.js and Linguist. It then added 24 Rust files each from Tokio, Serde, Rayon, Itertools and Axum. It contains paths, revisions and a checksum, so it can be checked without vendoring other projects' source.

The 503 files are regression data. The first 383-file run scored 99.29%, including 94.77% for Rust. Recognizing whitespace between a macro's `!` and its delimiter raised those 40 Rust files to 99.85%. The next 120 Rust files scored 99.11% on first windows. One of those files exposed a quoted `]` that ended an attribute early and left subsequent lines in string color. Tracking quotes and bracket depth raised whole-file agreement on those 120 files from 97.89% to 98.93%.

A final 100 Rust files held back from these fixes scored **99.21%** on first windows and **99.27%** on whole files. To select these files, take regular, non-symlink `.rs` files of 512 through 64,000 bytes in each of the five Rust projects above. Sort by the SHA-256 digest of the UTF-8 repository-relative path using forward slashes. The first 24 are in the manifest. The next 20 from each project form the additional check.

These samples exercise particular projects. A lexer can misclassify constructors, qualified names, preprocessor output or generic arguments in other code. A cold jump into a long string or comment can also lose the opener outside the [bounded lookback](../limitations.md#lexical-highlighting).

## Reproduce the comparison

Build the packages from the repository root. The default command uses local source files and the language fixtures. The comparison also accepts a list of paths and an optional `--language` override.

```sh
bun run build --filter='./packages/*'
bun run --cwd packages/lexical bench:compare
```

To reproduce the table, check out the pinned source revisions into a fresh directory. The script below only reads source text from those repositories. The comparison validates the combined input checksum before parsing.

```sh
inputs=$(mktemp -d)
python3 - "$inputs" <<'PY'
import json
import subprocess
import sys
from pathlib import Path

manifest = json.loads(Path("packages/lexical/bench/corpus.json").read_text())
for slug, commit in manifest["projects"].items():
    folder = Path(sys.argv[1]) / slug.split("/")[-1]
    subprocess.run(["git", "init", "-q", folder], check=True)
    url = "https://github.com/" + slug + ".git"
    subprocess.run(["git", "fetch", "-q", "--depth=1", url, commit], cwd=folder, check=True)
    subprocess.run(["git", "-c", "core.autocrlf=false", "checkout", "-q", "--detach", "FETCH_HEAD"], cwd=folder, check=True)
PY
bun run --cwd packages/lexical bench:compare --corpus "$inputs"
bun run --cwd packages/lexical bench:compare --corpus "$inputs" --full
```

## How soon colors appear

On an Apple M1 MacBook Air on AC power, headless Chromium ran the standalone plugin over about 50,000 lines made by repeating each language fixture. The editor measured 720 × 260 CSS pixels with a line height of 20 pixels. A wrapper timed only the synchronous provider call. Each fresh run made 110 jumps and 110 first-character edits, discarding the first 10 of each. Across the seven languages below, the median of three runs' p95 values was **0.2 ms per jump** and **0.1 ms per edit**. Timer resolution was approximately 0.1 ms.

The paired test used a warm lexer and a fresh worker on smaller documents of about 16,500 UTF-16 units. The editor already had provisional runs when `setText` returned with status `loading`. The table gives the median elapsed time from the start of `setText` to each event across three browser runs. The final event includes worker initialization and highlight delivery. The timings exclude rasterization and display.

| Language   | First standalone scan, 50k lines | Preview ready by return, 16k units | Worker settled, 16k units |
| ---------- | -------------------------------: | ---------------------------------: | ------------------------: |
| TypeScript |                           1.1 ms |                             2.2 ms |                  236.4 ms |
| Rust       |                           1.1 ms |                             2.8 ms |                  107.6 ms |
| Python     |                           0.7 ms |                             2.0 ms |                   87.4 ms |
| C          |                           0.6 ms |                             2.0 ms |                   87.4 ms |
| C++        |                           0.6 ms |                             1.7 ms |                  262.6 ms |
| Zig        |                           0.5 ms |                             1.9 ms |                  102.4 ms |
| Go         |                           0.5 ms |                             1.8 ms |                   70.7 ms |

## Scanner cost

Node 26.12.1 on the same Mac timed batches of 4,096-unit windows. The following numbers compare the first implementations of the new languages with the optimized scanners. Each run alternated the two implementations on the same inputs for 35 warm-up and 60 measured batches. The table gives the median per-window cost of the three runs' medians. The sample includes up to 21 sufficiently long files per language from the development set. The final version also has more syntax rules. These are engineering measurements, separate from the 503-file agreement scores.

| Language | Windows per batch | Initial |   Final |
| -------- | ----------------: | ------: | ------: |
| Rust     |                17 | 59.5 µs | 49.4 µs |
| Python   |                21 | 64.7 µs | 57.0 µs |
| C        |                18 | 72.6 µs | 56.0 µs |
| Zig      |                21 | 86.2 µs | 71.3 µs |
| C++      |                19 | 99.4 µs | 83.4 µs |
| Go       |                17 | 88.5 µs | 80.6 µs |
| Java     |                19 | 53.3 µs | 51.2 µs |
| C#       |                14 | 91.9 µs | 77.8 µs |
| CSS      |                 7 | 48.5 µs | 44.8 µs |
| JSON     |                 6 | 32.7 µs | 17.5 µs |
| JSONC    |                 6 | 31.8 µs | 17.4 µs |

The editor scanner now packs the viewport once. It clips the first visible token in each block, then copies the remaining runs into packed columns. A 48-line TypeScript viewport over 5,000 repeated lines went from 63.8 to 53.2 µs per jump, 16.7 to 13.7 µs for changing one visible identifier, and 8.1 to 5.4 µs when only text outside the window changed. The baseline is the JavaScript and TypeScript prototype rebuilt on the same editor. Each run used 140 prepared snapshots or positions per batch, five warm-up batches and 21 measured batches.

On the [original 21 TypeScript samples](lexical-highlighting.md#warm-typescript-scanning), the median warm scan across three runs was 61.56 µs for Singapore, 117.75 µs for Sugar High, 140.58 µs for TanStack Highlight, 391.44 µs for Rangi and 533.78 µs for Speed Highlight. The first run was slower across all five. The public scanners return different representations, and this comparison times scanning only. It does not establish a ranking on other inputs or in other engines.

## What ships

The [release check](../../scripts/release-tarballs.ts) installs workspace tarballs into a fresh consumer and builds editor entries with Vite 8.3.1. The plain DOM editor contributed 279,786 gzip bytes of JavaScript. Each number below is the increase over that entry after minification and gzip. CSS is separate. The supplemental entries used the same build settings, editor constructor and `setText` call.

| Selection                               | Added plugin bytes, gzip |  Added snippet bytes, gzip |
| --------------------------------------- | -----------------------: | -------------------------: |
| All languages                           |                   13,625 |                          — |
| JavaScript with JSX, TypeScript and TSX |                    4,684 | 3,511 for TypeScript alone |
| Demo selection including CSS and JSON   |                    6,378 |                          — |
| Rust                                    |                    4,774 |                      3,687 |
| Python                                  |                    4,508 |                      3,414 |
| Rust and Python                         |                    5,874 |                          — |
| C                                       |                    4,744 |                      3,655 |
| C++                                     |                    5,374 |                          — |
| Zig                                     |                    4,152 |                      3,066 |
| Go                                      |                    4,340 |                          — |
| Java                                    |                    3,796 |                          — |
| C#                                      |                    4,919 |                          — |
| CSS                                     |                    3,831 |                          — |
| JSON                                    |                    2,691 |                      1,577 |
| JSONC                                   |                    2,692 |                          — |

For a fixed snippet, import `highlight` and one language from `@singapore-editor/lexical/languages`. For an editor, use `createLexicalHighlighter([rust, python]).plugin()` from the same entry. The default `createLexicalPlugin()` includes the entire catalog. The release check rejects worker dependencies in both lexical entries and unrelated scanners in the Rust-only build.

Selecting C alone previously included C++ rules and cost 5,333 gzip bytes in this setup. The JavaScript and TypeScript selection costs 277 more bytes than the original single-family prototype rebuilt on this editor (4,407 bytes). Most complete plugins exceed the issue's original 1–3 KB estimate. The plain editor and ordinary Tree-sitter entries include no scanner modules.
