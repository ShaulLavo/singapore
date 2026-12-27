# Initial JavaScript and TypeScript highlighting measurements

Run on 2026-12-27 for [issue 156](https://github.com/ShaulLavo/singapore/issues/156), on an Apple M1 MacBook Air with AC power. Measurements use the original JavaScript and TypeScript prototype on top of commit `1dd5fad2e`. The local browser used Playwright's headless Chromium. No timing here sets a cross-machine pass threshold.

See [the expanded language comparison](lexical-languages.md) for the current scanners, viewport cache and bundle costs on the newer editor.

## First-frame work

The [browser tests](../../packages/lexical/test/paint.browser.test.ts) check that the first token paint already has colors. They exercise both CSS highlights and spans, and compare the final tokens with a separate editor running only the selected backend. The initial text event and the worker's settled event remain distinct.

For the timing run, a wrapper measured the synchronous viewport highlighter using `performance.now()`. The editor was 720 × 260 CSS pixels with a 20-pixel line height. The fixture repeated this line, including its newline, 50,000 times.

```ts
export function visibleValue(item: FileMeta) {
  return item.name + ' 🎉'
}
```

In three fresh Chromium runs the first standalone open called the lexer once, for 25 mounted rows and 375 runs. This took 1.2, 1.2 and 1.1 ms. The whole synchronous `setText` call took 23.8, 22.4 and 21.9 ms respectively. The latter includes constructing the 3.7-million-unit document.

Each run then jumped to row `20 + (i * 1637) % 49000` 110 times, returned to the top and changed the first character between uppercase and lowercase 110 times. Discarding the first ten calls of each series, the lexer took 0.2 ms at p95 for jumps and 0.1 ms at p95 for edits in all three runs. Timer resolution was about 0.1 ms. The editor calls were synchronous. These numbers exclude the browser's subsequent layout, rasterization and display.

In a second editor in each run, with the scanner warm and a new Tree-sitter worker, the same 375 provisional runs were present when `setText` returned. The initial status was `loading`. It changed to `painted` 335, 315 and 320 ms after opening. These are times to the settled highlight, including the worker's visible-range work. Tree-sitter can provide partial colors earlier.

## Style agreement

Run the comparison after building the workspace.

```sh
bun run --cwd packages/lexical bench:compare
```

The [comparison](../../packages/lexical/bench/compare.ts) runs the built-in Tree-sitter palette on each complete file and the lexer on its first 4,096 UTF-16 units. The denominator includes each non-whitespace unit styled by either engine. It counts missing and extra colors as disagreements. A style includes foreground, background, font style, weight and decoration. Boundaries between identical styles do not affect the score.

| Repository samples                   | Files | Units compared | Different | Agreement |
| ------------------------------------ | ----: | -------------: | --------: | --------: |
| JavaScript in the comparison harness |    17 |         41,382 |       310 |    99.25% |
| TypeScript in the DOM editor         |   247 |        657,301 |     3,388 |    99.48% |
| TSX in the demo                      |     7 |         21,981 |       158 |    99.28% |

A separate check on 182 additional files from core, textbuffer, minimap, React tests and the stress harness gave 99.58% for JavaScript, 99.24% for TypeScript and 98.89% for TSX. That last sample had only two files. These scores do not establish exact syntax captures, VS Code theme agreement, or accuracy at an arbitrary cut in the middle of a file.

## Warm TypeScript scanning

The test used the first 4,096 UTF-16 units from each of 21 TypeScript source files in the unmodified checkout. To reconstruct the list at the base commit, sort the tracked `*.ts` paths under `packages/*/src` and `examples/app/src`, exclude declaration files, tests, fixtures and generated files, keep files strictly between 4,096 and 32,768 bytes, then take every nineteenth file starting with the first. Each library saw the same inputs. Bun 1.4.4 bundled the implementations together for Node 26.12.1. Three fresh processes rotated implementation order over 20 warmup and 60 measured passes. Each entry is the lower median pass duration divided by 21.

| Implementation                                                                                                                  | Run 1 (µs) | Run 2 (µs) | Run 3 (µs) | Output per pass           |
| ------------------------------------------------------------------------------------------------------------------------------- | ---------: | ---------: | ---------: | ------------------------- |
| Singapore `highlightLexical`                                                                                                    |      63.98 |      63.47 |      63.72 | 10,567 packed runs        |
| [Sugar High](https://github.com/huozhi/sugar-high/tree/156078fea7d75599fd74d1c411f4cda3005cbc6b) TypeScript `tokenize`          |     116.40 |     118.16 |     117.46 | 22,511 pairs              |
| [TanStack Highlight](https://github.com/TanStack/highlight/tree/d5464875d96963ec36b3da70484ed05f2ffc95d0) `collectScriptRanges` |     140.68 |     140.93 |     140.55 | 4,685 ranges              |
| [Rangi](https://github.com/pi0/rangi/tree/8d4fafc7df3740d57867e3b77e0954443276891f) `eachToken`                                 |     390.90 |     391.87 |     392.24 | 16,954 nonempty callbacks |
| [Speed Highlight](https://github.com/speed-highlight/core/tree/47384bf72ab2a54d677f058d6fa3803cbdbe8064) `tokenizeWith`         |     530.84 |     531.17 |     532.47 | 13,976 nonempty callbacks |

These paths produce different representations and recognize different syntax. The two callback implementations sent text to a counter. The comparison excludes initialization, HTML, the editor and painting. It ranks only this workload.

## Bundle cost

Vite 8.3.1 minified an entry that imports the built DOM editor and calls `setText`. Node compressed the emitted JavaScript using `gzipSync` and `brotliCompressSync` with their defaults. The increments below compare against the same editor without either lexical import.

| Entry                                                          | Added gzip bytes | Added Brotli bytes |
| -------------------------------------------------------------- | ---------------: | -----------------: |
| `highlightLexical` passed as initial tokens                    |            3,434 |              2,828 |
| `createLexicalPlugin` with the viewport cache and edit support |            4,337 |              3,617 |

The complete plugin exceeds the original 1–3 KB estimate. The [packed consumer check](../../scripts/release-tarballs.ts) verifies that neither the plain nor the ordinary Tree-sitter entry includes the scanner, and that the lexical editor leaves out the full syntax controller and worker backends. Compression ratios depend on the rest of the bundle.
