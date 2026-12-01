// Worker turn-interval and piece-table read tracker for bench/100k-lines.
// Tracks uninterrupted worker intervals across cooperative yieldWorker(),
// task-wait barriers (awaitAllWorkerTasks/awaitRuntimeTasks), tracked timers,
// and fetch/Response.arrayBuffer/WebAssembly waits rather than attempting full
// JS runtime event-loop reconstruction across untracked async boundaries.

const READ_KIND_MATERIALIZED = 0
const READ_KIND_STREAMED = 1
const READ_KIND_RETAINED = 2

export function createWorkerTurnTracker(now = () => performance.now()) {
  let activeStart = null
  let activeTrigger = null
  let activeRequests = 0
  let yieldWaits = 0
  let timerWaits = 0
  let ioWaits = 0
  let barrierWaits = 0
  let activityToken = 0
  let maxTurnMs = 0
  let maxTurnTrigger = null
  let runMaxTurnMs = 0
  let runMaxTurnTrigger = null

  const externalWaits = () => yieldWaits + timerWaits + ioWaits
  const totalWaits = () => externalWaits() + barrierWaits
  const isSuspended = () =>
    activeRequests <= 0 || (externalWaits() > 0 && activeRequests <= totalWaits())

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

  const ensureRunning = (trigger) => {
    activityToken += 1
    if (activeStart === null) {
      activeStart = now()
      activeTrigger = trigger ?? activeTrigger
      return
    }
    if (trigger) activeTrigger = trigger
  }

  const maybePause = () => {
    if (isSuspended()) pause()
  }

  const wrapAsyncIo = (run) => {
    const savedTrigger = activeTrigger
    ioWaits += 1
    activityToken += 1
    maybePause()
    let promise
    try {
      promise = Promise.resolve(run())
    } catch (error) {
      ioWaits = Math.max(0, ioWaits - 1)
      if (!isSuspended()) ensureRunning(savedTrigger)
      throw error
    }
    const resume = () => {
      ioWaits = Math.max(0, ioWaits - 1)
      if (!isSuspended()) ensureRunning(savedTrigger)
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

  const wrapPendingWait = (tasks, run) => {
    if (!Array.isArray(tasks) || tasks.length === 0) return Promise.resolve(run())
    const savedTrigger = activeTrigger
    barrierWaits += 1
    activityToken += 1
    let remaining = tasks.length
    let released = false
    const releaseBarrier = () => {
      if (released) return
      released = true
      barrierWaits = Math.max(0, barrierWaits - 1)
      if (!isSuspended()) ensureRunning(savedTrigger)
    }
    for (const task of tasks) {
      Promise.resolve(task)
        .finally(() => {
          remaining -= 1
          if (remaining === 0) releaseBarrier()
        })
        .catch(() => undefined)
    }
    maybePause()
    return Promise.resolve(run()).finally(releaseBarrier)
  }

  const createTimerWrappers = (origSetTimeout, origClearTimeout) => {
    const trackedTimers = new Set()
    const wrappedSetTimeout = (handler, timeout, ...args) => {
      if (typeof handler !== 'function') return origSetTimeout(handler, timeout, ...args)
      const tracked = activeRequests > 0
      const savedTrigger = tracked ? activeTrigger : 'timer'
      let timerId
      let settled = false
      if (tracked) {
        timerWaits += 1
        activityToken += 1
      }
      const invoke = (...cbArgs) => {
        if (tracked && !settled) {
          settled = true
          trackedTimers.delete(timerId)
          timerWaits = Math.max(0, timerWaits - 1)
        }
        ensureRunning(savedTrigger)
        try {
          return handler(...cbArgs)
        } finally {
          maybePause()
        }
      }
      timerId = origSetTimeout(invoke, timeout, ...args)
      if (tracked && !settled) trackedTimers.add(timerId)
      if (tracked) maybePause()
      return timerId
    }
    const wrappedClearTimeout = (timerId) => {
      if (trackedTimers.delete(timerId)) {
        timerWaits = Math.max(0, timerWaits - 1)
        activityToken += 1
        if (!isSuspended()) ensureRunning()
      }
      return origClearTimeout(timerId)
    }
    return { setTimeout: wrappedSetTimeout, clearTimeout: wrappedClearTimeout }
  }

  return {
    onRequestStart(trigger) {
      activeRequests += 1
      ensureRunning(trigger)
    },
    onRequestSyncReturn() {
      if (isSuspended()) {
        pause()
        return
      }
      if (ioWaits <= 0) return
      // A second request may have joined a shared in-flight fetch/WebAssembly promise
      // without issuing a new I/O call. Give immediate Promise.resolve responses a
      // microtask hop to call onRequestEnd(); otherwise pause until the I/O settles.
      const token = activityToken
      Promise.resolve()
        .then(() => Promise.resolve())
        .then(() => {
          if (token === activityToken && ioWaits > 0) pause()
        })
    },
    onRequestEnd() {
      activeRequests = Math.max(0, activeRequests - 1)
      activityToken += 1
      maybePause()
    },
    onYield(resolve) {
      const savedTrigger = activeTrigger
      yieldWaits += 1
      activityToken += 1
      maybePause()
      return () => {
        yieldWaits = Math.max(0, yieldWaits - 1)
        ensureRunning(savedTrigger)
        resolve()
      }
    },
    wrapPendingWait,
    wrapAsyncIo,
    createTimerWrappers,
    reset(includeRunPeaks = false) {
      maxTurnMs = 0
      maxTurnTrigger = null
      if (includeRunPeaks) {
        runMaxTurnMs = 0
        runMaxTurnTrigger = null
      }
    },
    snapshot() {
      let currentMax = maxTurnMs
      let currentTrigger = maxTurnTrigger
      let currentRunMax = runMaxTurnMs
      let currentRunTrigger = runMaxTurnTrigger
      if (activeStart !== null) {
        const live = Math.max(0, now() - activeStart)
        if (live > currentMax) {
          currentMax = live
          currentTrigger = activeTrigger
        }
        if (live > currentRunMax) {
          currentRunMax = live
          currentRunTrigger = activeTrigger
        }
      }
      return {
        maxUninterruptedMs: currentMax,
        maxUninterruptedTrigger: currentTrigger,
        runMaxUninterruptedMs: currentRunMax,
        runMaxUninterruptedTrigger: currentRunTrigger,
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
  if (
    typeof globalThis.Response === 'function' &&
    typeof globalThis.Response.prototype?.arrayBuffer === 'function'
  ) {
    const origArrayBuffer = globalThis.Response.prototype.arrayBuffer
    globalThis.Response.prototype.arrayBuffer = function (...args) {
      return tracker.wrapAsyncIo(() => origArrayBuffer.apply(this, args))
    }
  }
  if (typeof globalThis.setTimeout === 'function') {
    const origSetTimeout = globalThis.setTimeout.bind(globalThis)
    const origClearTimeout =
      typeof globalThis.clearTimeout === 'function'
        ? globalThis.clearTimeout.bind(globalThis)
        : () => undefined
    const timers = tracker.createTimerWrappers(origSetTimeout, origClearTimeout)
    globalThis.setTimeout = timers.setTimeout
    if (typeof globalThis.clearTimeout === 'function') {
      globalThis.clearTimeout = timers.clearTimeout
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
