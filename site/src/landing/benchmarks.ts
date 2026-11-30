/**
 * Verified benchmark measurements from `docs/performance/browser-compare-2026-10-08.md`
 * and `docs/performance/browser-compare-2026-10-08/summary.json`.
 *
 * Condition: 2026-10-08 UTC, headless Chromium 153.0.8010.12 on Linux x64 (i7-14700K,
 * 31.1 GiB RAM), noisy shared host, repeated TypeScript fixture, 3 repetitions.
 */

export type BenchmarkSize = 1 | 10 | 50 | 100

export type EditorMetricRow = {
  readonly singapore: number
  readonly monaco: number
  readonly codemirror: number
}

export type BenchmarkSlice = {
  readonly mib: BenchmarkSize
  readonly label: string
  readonly firstFrameMs: EditorMetricRow
  readonly endTypingP50Ms: EditorMetricRow
  readonly endTypingP95Ms: EditorMetricRow
  readonly scrollWorkP50Ms: EditorMetricRow
  readonly scrollWorkP95Ms: EditorMetricRow
  readonly highlightedOpenMs: EditorMetricRow
  readonly jsHeapMiB: EditorMetricRow
}

export const BENCHMARK_SLICES: readonly BenchmarkSlice[] = [
  {
    mib: 1,
    label: '1 MiB',
    firstFrameMs: { singapore: 29.3, monaco: 49.2, codemirror: 28.4 },
    endTypingP50Ms: { singapore: 31.7, monaco: 48.4, codemirror: 31.9 },
    endTypingP95Ms: { singapore: 32.3, monaco: 48.9, codemirror: 33.3 },
    scrollWorkP50Ms: { singapore: 1.5, monaco: 1.5, codemirror: 0.5 },
    scrollWorkP95Ms: { singapore: 2.7, monaco: 2.3, codemirror: 4.1 },
    highlightedOpenMs: { singapore: 299.9, monaco: 123.8, codemirror: 52.4 },
    jsHeapMiB: { singapore: 7.1, monaco: 10.5, codemirror: 4.8 },
  },
  {
    mib: 10,
    label: '10 MiB',
    firstFrameMs: { singapore: 29.6, monaco: 89.7, codemirror: 31.5 },
    endTypingP50Ms: { singapore: 32.0, monaco: 48.7, codemirror: 32.3 },
    endTypingP95Ms: { singapore: 32.3, monaco: 49.0, codemirror: 32.7 },
    scrollWorkP50Ms: { singapore: 0.3, monaco: 1.3, codemirror: 0.4 },
    scrollWorkP95Ms: { singapore: 0.5, monaco: 1.8, codemirror: 2.9 },
    highlightedOpenMs: { singapore: 1517.7, monaco: 169.4, codemirror: 56.1 },
    jsHeapMiB: { singapore: 25.2, monaco: 29.5, codemirror: 17.4 },
  },
  {
    mib: 50,
    label: '50 MiB',
    firstFrameMs: { singapore: 40.3, monaco: 268.0, codemirror: 76.3 },
    endTypingP50Ms: { singapore: 32.1, monaco: 47.6, codemirror: 32.2 },
    endTypingP95Ms: { singapore: 32.6, monaco: 48.7, codemirror: 32.8 },
    scrollWorkP50Ms: { singapore: 1.0, monaco: 1.3, codemirror: 2.7 },
    scrollWorkP95Ms: { singapore: 1.6, monaco: 1.6, codemirror: 3.5 },
    highlightedOpenMs: { singapore: 7310.6, monaco: 340.5, codemirror: 103.5 },
    jsHeapMiB: { singapore: 105.6, monaco: 90.8, codemirror: 72.7 },
  },
  {
    mib: 100,
    label: '100 MiB',
    firstFrameMs: { singapore: 50.8, monaco: 489.2, codemirror: 125.8 },
    endTypingP50Ms: { singapore: 31.7, monaco: 47.0, codemirror: 31.8 },
    endTypingP95Ms: { singapore: 32.3, monaco: 48.6, codemirror: 32.6 },
    scrollWorkP50Ms: { singapore: 1.2, monaco: 16.5, codemirror: 5.1 },
    scrollWorkP95Ms: { singapore: 2.1, monaco: 17.1, codemirror: 14.7 },
    highlightedOpenMs: { singapore: 16136.8, monaco: 559.2, codemirror: 146.1 },
    jsHeapMiB: { singapore: 206.1, monaco: 157.0, codemirror: 142.0 },
  },
] as const

export const BUNDLE_SIZES_KIB = {
  coreGzip: { singapore: 233.5, monaco: 773.1, codemirror: 62.1 },
  coreBrotli: { singapore: 191.9, monaco: 614.1, codemirror: 54.2 },
  typescriptJsGzip: { singapore: 319.9, monaco: 761.5, codemirror: 161.4 },
  typescriptTotalGzip: { singapore: 3074.1, monaco: 775.3, codemirror: 161.4 },
} as const

export function findBenchmarkSlice(mib: BenchmarkSize): BenchmarkSlice {
  for (const slice of BENCHMARK_SLICES) {
    if (slice.mib === mib) return slice
  }
  return BENCHMARK_SLICES[3]!
}
