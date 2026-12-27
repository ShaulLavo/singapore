# VS Code foreground agreement

Measured on 2026-12-27 against Singapore's Tree-sitter worker. The [workbench](../../site/src/landing/codePane.ts) shows the two passes independently. See the [theme API](../../packages/lexical/README.md#vs-code-themes), [raw counts](lexical-vscode.csv) and [built-in palette benchmark](lexical-languages.md).

**99.63% of colored positions matched in opening windows** across 1,044 files and nine themes. **5,598 of the 9,396 file and theme combinations** had no foreground differences in the window. A high character score can coexist with a conspicuous error on an individual name, operator or line.

## What the browser showed

Before the scope adapter, the first pass used the editor palette while the worker interpreted VS Code token rules. On Paper light, the two passes differed at 61 of 219 colored positions for Rust, 87 of 204 for Zig and 204 of 781 for React TSX. The built-in style benchmark does not measure this handoff.

With both passes using the same definitions, Chromium showed zero differences in the 98 comparisons of 14 homepage samples across seven palettes. The [browser tests](../../site/tests/workbench-colors.browser.ts) read the CSS highlight ranges, computed foregrounds and ordinary text color on the mounted rows. They also switch themes without editing and change the TSX text while the worker's grammar request is paused. These short examples are regression tests. They are excluded from the file scores.

In a separate visual check, screenshots of the code pane matched byte for byte for React TSX, Rust, Zig, Python and C at 390 and 800 CSS pixels in both Paper schemes. All 20 Tree-sitter screenshots also matched their originals from before the lexer changes.

## File results

The [comparison](../../packages/lexical/bench/compare.ts) parses the whole normalized file first. The viewport scanner receives a request for its first 4,096 UTF-16 units. The whole-file column scans the complete string with `highlightLexical`. For each non-whitespace position, the [scorer](../../packages/lexical/bench/reference.ts) compares the foreground from each pass, falling back to `editor.foreground`. A position counts when either pass differs from that default. Extra and missing color both count as errors. Removing an extra color can reduce the denominator.

The nine definitions are [Paper light and dark, GitHub Dark and Light, Gruvbox Dark, Everforest Dark and Vitesse Light](../../site/src/landing/themes.ts), plus Dark+ and Light+ from `@shikijs/themes`. The reference uses Singapore's VS Code scope engine for all nine. No VS Code process, language server or semantic tokens participate. The metric covers foreground color only. It includes strings, comments and punctuation, and ignores token boundaries, weight, italics and background.

Each scored position has equal weight. The two minimum columns give the lowest unrounded score among the nine themes for that language, rounded for display. The last column counts file and theme combinations with at least one colored position and no viewport errors.

| Language   | Files | Viewport | Whole file | Min viewport | Min whole file | Exact windows |
| ---------- | ----: | -------: | ---------: | -----------: | -------------: | ------------: |
| Rust       |   160 |  99.726% |    99.735% |      99.634% |        99.665% |   720 / 1,440 |
| Zig        |    40 |  99.954% |    99.970% |      99.945% |        99.963% |     294 / 360 |
| React TSX  |   240 |  99.492% |    99.486% |      99.299% |        99.269% | 1,237 / 2,160 |
| TypeScript |   275 |  99.581% |    99.601% |      99.477% |        99.524% | 1,314 / 2,475 |
| JavaScript |    19 |  99.638% |    99.675% |      99.477% |        99.590% |      60 / 171 |
| Demo TSX   |     7 |  99.881% |    99.915% |      99.816% |        99.879% |       19 / 63 |
| Python     |    40 |  99.818% |    99.785% |      99.774% |        99.738% |     194 / 360 |
| C          |    40 |  99.765% |    99.767% |      99.735% |        99.736% |     239 / 360 |
| C++        |    40 |  99.632% |    99.443% |      99.567% |        99.367% |     142 / 360 |
| C#         |    40 |  99.599% |    99.584% |      99.517% |        99.501% |     249 / 360 |
| Go         |    40 |  99.422% |    99.418% |      99.270% |        99.267% |     241 / 360 |
| Java       |    40 |  99.949% |    99.867% |      99.935% |        99.820% |     344 / 360 |
| CSS        |    40 |  99.609% |    99.610% |      99.229% |        99.235% |     340 / 360 |
| JSON       |     7 |  99.998% |   100.000% |      99.990% |       100.000% |       61 / 63 |
| JSONC      |    16 | 100.000% |   100.000% |     100.000% |       100.000% |     144 / 144 |

The viewport had 57,548 differences across 15,735,701 scored positions. Whole files had 140,908 differences across 36,902,317 positions, or 99.62% agreement. 5,107 whole-file comparisons were exact.

The [original manifest](../../packages/lexical/bench/corpus.json) contributes 503 files. The [React manifest](../../packages/lexical/bench/react.json) adds 40 TSX files each from Radix Primitives, TanStack Query, React Hook Form, SWR, Headless UI and Recharts. Each project contributed regular TSX files from 512 through 64,000 bytes, sorted by the SHA-256 digest of the repository-relative path. Tests, demos and library code were eligible. Both manifests include pinned Git revisions and a checksum of the inputs. The remaining 301 files are TypeScript from the editor, JavaScript from the comparison harness and TSX from the demo at `96375d68c`. Use that revision to reproduce the local file counts.

These files helped refine the scanners. They measure regression coverage. Expect different results on other code or themes, especially for nested generic calls, destructuring, Rust macro bodies, and scroll positions that start far from a delimiter. See the [window limits](../limitations.md#lexical-highlighting).

## Full imported themes

A separate check used the unmodified `dark-plus`, `light-plus`, `github-dark`, `github-light`, `one-dark-pro`, `dracula`, `vitesse-dark` and `nord` definitions from `@shikijs/themes` 4.5.0. It reused the pinned Rust, Zig and React TSX inputs. The lowest viewport scores were 99.40% for Rust, 99.87% for Zig and 99.19% for React TSX. The corresponding whole-file minimums were 99.43%, 99.93% and 99.17%. These checks are separate from the nine-theme totals above.

## Opening cost

At `066a38a0c`, headless Chromium 153.0.8010.12 ran the production homepage at 1366 × 900 on a shared Linux i7-14700K. Each of 25 new browser contexts opened React TSX in Paper light with both passes enabled, then selected Rust and Zig in that order. Rust and Zig share an already-loaded editor and palette. A separate lexical-only page cycled through the three samples 45 times, discarding the first five cycles. The values below come from the [workbench readout](../../site/src/landing/paintTimes.ts), in milliseconds.

| Sample    | First scan median | First scan p95 | Text ready median | Text ready p95 | Warm scan median |
| --------- | ----------------: | -------------: | ----------------: | -------------: | ---------------: |
| React TSX |               2.5 |            3.7 |              16.1 |           22.2 |              0.2 |
| Rust      |               0.9 |            1.3 |               6.4 |            8.3 |              0.1 |
| Zig       |               0.6 |            1.1 |               5.0 |            7.9 |              0.1 |

The scan includes creating the token store. Text ready includes the scan, row layout, editor setup during session attachment and CSS range registration. Both end before rasterization or display. A cold React text update can exceed the 16.7 ms frame budget at 60 Hz. The machine was running other jobs, and the readout reports tenths of a millisecond.

The [packed consumer check](../../scripts/release-tarballs.ts) at `96375d68c` measured 280,436 gzip bytes for the plain DOM editor, 285,947 with Rust alone, 295,096 with the full lexer and 305,641 with VS Code scope support. The optional module added 10,545 gzip bytes. These figures cover minified JavaScript and exclude the theme data supplied by the app.

## Reproduce

From the repository root, prepare a temporary input directory. This checks out the pinned source and reads it as text. It does not install or execute code from those projects.

```sh
bun run build -- --filter='singapore-editor-site^...'
inputs=$(mktemp -d)
python3 - "$inputs" <<'PY'
import json
import subprocess
import sys
from pathlib import Path

for name in ("corpus", "react"):
    source = Path("packages/lexical/bench") / (name + ".json")
    for slug, commit in json.loads(source.read_text())["projects"].items():
        folder = Path(sys.argv[1]) / slug.split("/")[-1]
        subprocess.run(["git", "init", "-q", folder], check=True)
        url = "https://github.com/" + slug + ".git"
        subprocess.run(["git", "fetch", "-q", "--depth=1", url, commit], cwd=folder, check=True)
        subprocess.run(["git", "-c", "core.autocrlf=false", "checkout", "-q", "--detach", "FETCH_HEAD"], cwd=folder, check=True)
PY
```

Write the actual theme definitions to one file. Only the two theme data files come from Shiki. Tree-sitter produces the reference colors.

```sh
bun -e '
import { PAPER_LIGHT_VSCODE, PAPER_DARK_VSCODE, WORKBENCH_THEMES } from "./site/src/landing/themes.ts"
import dark from "./packages/shiki/node_modules/@shikijs/themes/dist/dark-plus.mjs"
import light from "./packages/shiki/node_modules/@shikijs/themes/dist/light-plus.mjs"
const presets = WORKBENCH_THEMES.flatMap(p => p.vscode ? [p.vscode] : [])
console.log(JSON.stringify([PAPER_LIGHT_VSCODE, PAPER_DARK_VSCODE].concat(presets, dark, light)))
' > "$inputs/themes.json"
bun run --cwd packages/lexical bench:compare --vscode "$inputs/themes.json" --corpus "$inputs"
bun run --cwd packages/lexical bench:compare --vscode "$inputs/themes.json" --corpus "$inputs" --manifest bench/react.json
bun run --cwd packages/lexical bench:compare --vscode "$inputs/themes.json"
```

The last command also prints the small language fixtures. Use its `typescript`, `javascript` and `tsx` rows for the local files. Sum the raw differences and units before calculating percentages. A single theme JSON file and individual source paths also work.

For the separate browser check, build the site and run `bun run --cwd site test:browser tests/workbench-colors.browser.ts` with Chromium installed.
