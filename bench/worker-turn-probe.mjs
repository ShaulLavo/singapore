// Exact synchronous worker turn and piece-table read tracker for bench/100k-lines.
// Measures uninterrupted worker execution between cooperative yieldWorker(),
// task-wait barriers (awaitAllWorkerTasks/awaitRuntimeTasks), timers, and async I/O
// without counting idle wait or macrotask scheduling delay.

const READ_KIND_MATERIALIZED = 0
const READ_KIND_STREAMED = 1
const READ_KIND_RETAINED = 2

export function createWorkerTurnTracker(now = () => performance.now()) {
  let activeStart = null
  let activeTrigger = null
  let pendingWaits = 0
  let turnEndToken = 0
  let maxTurnMs = 0
  let maxTurnTrigger = null
  let runMaxTurnMs = 0
  let runMaxTurnTrigger = null

  const pause = () => {
    if (activeStart === null) return
    const elapsed = Math.max(0, now() - activeStart)
    if (elapsed > maxTurnMs) {
      maxTurnMs = elapsed
      maxTurnTrigger = activeTrigger
    }
    if (elapsed > runMaxTurnMs) {
      runMaxTurnMs = elapsed
      runMaxTurnTrigger = activeTrigger
    }
    activeStart = null
  }

  const start = (trigger) => {
    turnEndToken += 1
    if (activeStart !== null) pause()
    activeStart = now()
    activeTrigger = trigger
  }

  const scheduleTurnEnd = () => {
    const token = ++turnEndToken
    queueMicrotask(() => {
      if (token === turnEndToken) pause()
    })
  }

  const wrapAsyncWait = (run) => {
    const savedTrigger = activeTrigger
    pendingWaits += 1
    pause()
    let promise
    try {
      promise = Promise.resolve(run())
    } catch (error) {
      pendingWaits = Math.max(0, pendingWaits - 1)
      start(savedTrigger)
      throw error
    }
    const resume = () => {
      pendingWaits = Math.max(0, pendingWaits - 1)
      if (activeStart === null) start(savedTrigger)
    }
    return promise.then(
      (value) => {
        resume()
        return value
      },
      (error) => {
        resume()
        throw error
      },
    )
  }

  return {
    onRequestStart(trigger) {
      start(trigger)
    },
    onRequestSyncReturn() {
      if (pendingWaits > 0) pause()
    },
    scheduleTurnEnd,
    onYield(resolve) {
      const savedTrigger = activeTrigger
      pause()
      return () => {
        start(savedTrigger)
        resolve()
      }
    },
    wrapPendingWait: wrapAsyncWait,
    wrapAsyncIo: wrapAsyncWait,
    wrapTimerCallback(callback) {
      const savedTrigger = activeTrigger
      pause()
      return (...args) => {
        start(savedTrigger)
        try {
          return callback(...args)
        } finally {
          scheduleTurnEnd()
        }
      }
    },
    reset(includeRunPeaks = false) {
      maxTurnMs = 0
      maxTurnTrigger = null
      if (includeRunPeaks) {
        runMaxTurnMs = 0
        runMaxTurnTrigger = null
      }
    },
    snapshot() {
      return {
        maxUninterruptedMs: maxTurnMs,
        maxUninterruptedTrigger: maxTurnTrigger,
        runMaxUninterruptedMs: runMaxTurnMs,
        runMaxUninterruptedTrigger: runMaxTurnTrigger,
      }
    },
  }
}

export function createTimestampedReadLog(
  nowEpoch = () => performance.timeOrigin + performance.now(),
) {
  // Flat triples [epochMs, units, kindCode] keep allocation negligible on hot reads.
  const events = []
  return {
    record(units, kind) {
      if (units <= 0) return
      let code = READ_KIND_MATERIALIZED
      if (kind === 'stream') code = READ_KIND_STREAMED
      else if (kind === 'retained') code = READ_KIND_RETAINED
      events.push(nowEpoch(), units, code)
    },
    reset() {
      events.length = 0
    },
    sumThrough(cutoffEpochMs) {
      let materializedUnits = 0
      let streamedUnits = 0
      let retainedUnits = 0
      for (let i = 0; i < events.length; i += 3) {
        const at = events[i]
        if (cutoffEpochMs !== undefined && at > cutoffEpochMs) continue
        const units = events[i + 1]
        const code = events[i + 2]
        if (code === READ_KIND_STREAMED) streamedUnits += units
        else if (code === READ_KIND_RETAINED) retainedUnits += units
        else materializedUnits += units
      }
      return { materializedUnits, streamedUnits, retainedUnits }
    },
  }
}

function wrapWorkerAsyncApis(tracker) {
  if (typeof globalThis.fetch === 'function') {
    const origFetch = globalThis.fetch.bind(globalThis)
    globalThis.fetch = (...args) => tracker.wrapAsyncIo(() => origFetch(...args))
  }
  if (typeof globalThis.setTimeout === 'function') {
    const origSetTimeout = globalThis.setTimeout.bind(globalThis)
    globalThis.setTimeout = (handler, timeout, ...args) => {
      if (typeof handler !== 'function') return origSetTimeout(handler, timeout, ...args)
      return origSetTimeout(tracker.wrapTimerCallback(handler), timeout, ...args)
    }
  }
  const wasm = globalThis.WebAssembly
  if (!wasm) return
  for (const method of ['compile', 'instantiate', 'instantiateStreaming']) {
    if (typeof wasm[method] !== 'function') continue
    const orig = wasm[method].bind(wasm)
    wasm[method] = (...args) => tracker.wrapAsyncIo(() => orig(...args))
  }
}

export function installWorkerBenchProbe() {
  const scope = globalThis
  if (scope.__benchWorkerProbeInstalled) return scope.__benchWrapWorkerMessageHandler
  scope.__benchWorkerProbeInstalled = true

  const tracker = createWorkerTurnTracker()
  const readLog = createTimestampedReadLog()
  wrapWorkerAsyncApis(tracker)

  scope.__benchWorkerTurn = tracker
  scope.__benchPieceTableRead = (units, kind) => readLog.record(units, kind)

  const origPostMessage =
    typeof scope.postMessage === 'function' ? scope.postMessage.bind(scope) : null

  const handleControl = (raw) => {
    if (!raw || !raw.__benchProbe || typeof raw.id !== 'number' || !origPostMessage) return false
    if (raw.__benchProbe === 'reset') {
      tracker.reset(Boolean(raw.includeRunPeaks))
      readLog.reset()
      origPostMessage({ id: raw.id, ok: true, __benchProbeReply: true })
      return true
    }
    if (raw.__benchProbe === 'snapshot') {
      const turn = tracker.snapshot()
      origPostMessage({
        id: raw.id,
        ok: true,
        __benchProbeReply: true,
        stats: {
          maxUninterruptedMs: turn.maxUninterruptedMs,
          maxUninterruptedTrigger: turn.maxUninterruptedTrigger,
          runMaxUninterruptedMs: turn.runMaxUninterruptedMs,
          runMaxUninterruptedTrigger: turn.runMaxUninterruptedTrigger,
          sourceReads: readLog.sumThrough(raw.cutoffEpochMs),
        },
      })
      return true
    }
    return false
  }

  scope.__benchWrapWorkerMessageHandler = (handler) => (event) => {
    if (handleControl(event.data)) return
    handler(event)
  }

  return scope.__benchWrapWorkerMessageHandler
}
