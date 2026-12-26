import type { EditorSyntaxAnalysis } from '@singapore-editor/core'
import type { TreeSitterParseResult, TreeSitterDegradedState } from './types'
import { CancellationFlag } from './cancellationFlag'

export type CancellationContext = {
  readonly startedAt: number
  readonly budgetMs: number
  readonly grammarVersion?: number
  readonly parent?: CancellationContext
  readonly isStale?: () => boolean
  readonly yieldParsing?: boolean
  readonly flag: Int32Array | null
  readonly measurements?: Map<string, number>
  readonly counts?: Map<string, number>
}

let grammarReplacementVersion = 0

export const currentGrammarReplacementVersion = (): number => grammarReplacementVersion

export const bumpGrammarReplacementVersion = (): number => {
  grammarReplacementVersion += 1
  return grammarReplacementVersion
}

export const PARSE_BUDGET_MS = 20_000

export const QUERY_BUDGET_MS = 20_000

export class SyntaxRequestCancelled extends Error {
  public constructor() {
    super('Tree-sitter request cancelled')
  }
}

/** The snapshot a paced range query was reading was replaced or released while it was paused. */
export class RangeSnapshotReleased extends SyntaxRequestCancelled {}

export const isWorkerCancellationError = (error: unknown): boolean => {
  if (error instanceof SyntaxRequestCancelled) return true
  return (
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  )
}

export const createErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message
  return String(error)
}

export const isStale = (context: CancellationContext): boolean => {
  if (context.parent && isStale(context.parent)) return true
  if (
    context.grammarVersion !== undefined &&
    context.grammarVersion !== grammarReplacementVersion
  ) {
    return true
  }
  return Boolean(context.isStale?.())
}

export const cancellationAnalysis = (
  context: CancellationContext,
): Extract<EditorSyntaxAnalysis, { kind: 'cancelled' }> => ({
  kind: 'cancelled',
  coveredRange: { startIndex: 0, endIndex: 0 },
  reason:
    isStale(context) ||
    (context.flag && Atomics.load(context.flag, 0) === CancellationFlag.cancelled)
      ? 'superseded'
      : 'budget',
  elapsedMs: nowMs() - context.startedAt,
  budgetMs: context.budgetMs,
  timings: phaseTimings(context),
})

export const createCancellationContext = (
  cancellationBuffer: SharedArrayBuffer | undefined,
  budgetMs: number,
): CancellationContext => ({
  startedAt: nowMs(),
  budgetMs,
  grammarVersion: grammarReplacementVersion,
  measurements: new Map(),
  counts: new Map(),
  flag: cancellationBuffer ? new Int32Array(cancellationBuffer) : null,
})

export const incrementCount = (context: CancellationContext, name: string, value: number): void => {
  context.counts?.set(name, (context.counts.get(name) ?? 0) + value)
}

/** How much of the document an edit scanned for injections, in UTF-16 units. */
export const editStatistics = (context: CancellationContext): Readonly<Record<string, number>> => ({
  injectionScanUnits: context.counts?.get('injectionScanUnits') ?? 0,
})

export const measurePhase = <T>(context: CancellationContext, name: string, run: () => T): T => {
  const start = nowMs()
  try {
    return run()
  } finally {
    context.measurements?.set(name, (context.measurements.get(name) ?? 0) + nowMs() - start)
  }
}

export const phaseTimings = (context: CancellationContext): TreeSitterParseResult['timings'] =>
  Array.from(context.measurements ?? [], ([name, durationMs]) => ({
    name: `treeSitter.${name}`,
    durationMs,
  }))

export const runWorkerPhase = <T>(phase: string, run: () => T): T => {
  try {
    return run()
  } catch (error) {
    throw workerPhaseError(phase, error)
  }
}

export const runAsyncWorkerPhase = async <T>(phase: string, run: () => Promise<T>): Promise<T> => {
  try {
    return await run()
  } catch (error) {
    throw workerPhaseError(phase, error)
  }
}

export const runOptionalWorkerPhase = <T>(
  phase: string,
  fallback: T,
  degraded: TreeSitterDegradedState[],
  run: () => T,
): T => {
  try {
    return run()
  } catch (error) {
    if (isWorkerCancellationError(error)) throw error

    recordOptionalWorkerPhaseFailure(phase, error, degraded, 'optional-phase-failed')
    return fallback
  }
}

export const runOptionalAsyncWorkerPhase = async <T>(
  phase: string,
  fallback: T,
  degraded: TreeSitterDegradedState[],
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run()
  } catch (error) {
    if (isWorkerCancellationError(error)) throw error
    recordOptionalWorkerPhaseFailure(phase, error, degraded, 'optional-phase-failed')
    return fallback
  }
}

const workerPhaseError = (phase: string, error: unknown): Error => {
  if (isWorkerCancellationError(error))
    return error instanceof Error ? error : new SyntaxRequestCancelled()

  const message = `Tree-sitter ${phase} failed: ${createErrorMessage(error)}`
  const nextError = new Error(message)
  if (error instanceof Error) {
    nextError.name = error.name
    nextError.stack = error.stack
  }

  return nextError
}

export const recordOptionalWorkerPhaseFailure = (
  phase: string,
  error: unknown,
  degraded: TreeSitterDegradedState[],
  kind: TreeSitterDegradedState['kind'],
): void => {
  const message = createErrorMessage(error)
  degraded.push({ kind, phase, message })
  console.warn(`[tree-sitter-worker] optional phase failed: ${phase}: ${message}`)
}

// Slices yield through a posted message: nested zero-delay timeouts are clamped to 4 ms after five levels,
// which left the worker idle a third of the time between 8 ms parse slices. A message is still a
// macrotask, so requests and cancellations queued meanwhile run between slices.
const pendingYields: (() => void)[] = []

let yieldChannel: MessageChannel | null = null

export const yieldWorker = (): Promise<void> =>
  new Promise((resolve) => {
    if (!yieldChannel) {
      yieldChannel = new MessageChannel()
      yieldChannel.port1.onmessage = () => pendingYields.shift()?.()
      // Node keeps a port with a listener alive; the worker's lifetime is its owner's decision.
      ;(yieldChannel.port1 as { unref?: () => void }).unref?.()
      ;(yieldChannel.port2 as { unref?: () => void }).unref?.()
    }
    pendingYields.push(resolve)
    yieldChannel.port2.postMessage(null)
  })

export const disposeIdleYieldChannel = (): void => {
  if (!yieldChannel || pendingYields.length > 0) return
  yieldChannel.port1.close()
  yieldChannel.port2.close()
  yieldChannel = null
}

export const isCancelled = (context: CancellationContext): boolean => {
  if (context.parent && isCancelled(context.parent)) return true
  if (isStale(context)) return true
  if (context.flag && Atomics.load(context.flag, 0) === CancellationFlag.cancelled) return true
  return nowMs() - context.startedAt > context.budgetMs
}

export const assertNotCancelled = (context: CancellationContext): void => {
  if (isCancelled(context)) throw new SyntaxRequestCancelled()
}

export const nowMs = (): number => globalThis.performance?.now() ?? Date.now()
