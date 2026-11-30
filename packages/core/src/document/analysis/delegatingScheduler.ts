import { nowMs } from '../../runtime/clock'
import { createPortableAbortController, type PortableAbortSignal } from '../../runtime/cancellation'
import {
  EditorWorkScheduler,
  type EditorScheduledWorkHandle,
  type EditorScheduleWorkOptions,
  type EditorWorkSchedulerLike,
} from '../../runtime/workScheduler'

type DelegatedDocumentTask = {
  readonly key: string
  readonly options: EditorScheduleWorkOptions<unknown>
  readonly scheduledAt: number
  scheduler: EditorWorkScheduler
  handle: EditorScheduledWorkHandle | null
  started: boolean
  cancelled: boolean
}

/**
 * Shares live attached editors' work schedulers for a document's analysis without tying the shared
 * analysis lifetime to any single view's scheduler. When a view detaches while sibling views (or
 * explicit analysis ownership) remain live, pending tasks on the departing scheduler migrate onto
 * a surviving view's scheduler (or a lazy fallback scheduler) before the departing editor disposes.
 */
export class DelegatingDocumentWorkScheduler implements EditorWorkSchedulerLike {
  readonly #borrowed: EditorWorkScheduler[] = []
  #fallback: EditorWorkScheduler | null = null
  readonly #active = new Map<string, DelegatedDocumentTask>()
  #disposed = false

  addScheduler(scheduler: EditorWorkScheduler): void {
    if (this.#disposed) return
    this.#borrowed.push(scheduler)
  }

  removeScheduler(scheduler: EditorWorkScheduler): void {
    const index = this.#borrowed.indexOf(scheduler)
    if (index === -1) return
    this.#borrowed.splice(index, 1)
    if (this.#disposed || this.#borrowed.includes(scheduler)) return

    for (const task of Array.from(this.#active.values())) {
      if (task.scheduler !== scheduler) continue
      if (task.cancelled) {
        this.#active.delete(task.key)
        continue
      }
      if (task.handle !== null && !task.handle.isActive()) {
        this.#active.delete(task.key)
        continue
      }
      if (task.started) {
        // Keep tracking in-flight tasks so final disposal still cancels them on the scheduler
        // that started them (important when the departing view borrowed a host scheduler).
        continue
      }
      // Cancel on the departing scheduler without firing the caller's cancel callback, then
      // re-schedule onto a surviving scheduler so sibling views never lose pending analysis work.
      if (task.handle !== null) {
        task.handle.cancel()
      } else {
        // `removeScheduler` may be re-entered synchronously from `scheduler`'s `scheduled` event
        // before `schedule()` has returned `handle`; cancel directly by key on `scheduler`.
        scheduler.cancel(task.key, 'migrated')
      }
      if (this.#disposed || task.cancelled || this.#active.get(task.key) !== task) continue
      const next = this.#targetScheduler()
      const elapsed = Math.max(0, nowMs() - task.scheduledAt)
      const originalDelay =
        task.options.delayMs && task.options.delayMs > 0 ? task.options.delayMs : 0
      const remainingDelay = originalDelay > 0 ? Math.max(0, originalDelay - elapsed) : 0
      task.scheduler = next
      task.handle = null
      const migratedHandle = this.#scheduleOnTarget(next, task, {
        ...task.options,
        delayMs: remainingDelay,
        defer: remainingDelay === 0 ? (task.options.defer ?? true) : task.options.defer,
      })
      if (task.scheduler === next) {
        task.handle = migratedHandle
        if (!migratedHandle.isActive() && this.#active.get(task.key) === task) {
          this.#active.delete(task.key)
        }
      }
    }
  }

  schedule<T>(options: EditorScheduleWorkOptions<T>): EditorScheduledWorkHandle {
    if (this.#disposed) {
      const controller = createPortableAbortController()
      controller.abort('scheduler-disposed')
      return {
        key: options.key,
        token: -1,
        signal: controller.signal,
        cancel: () => undefined,
        isActive: () => false,
      }
    }

    const existing = this.#active.get(options.key)
    if (
      existing &&
      options.replace === false &&
      (existing.handle?.isActive() ?? !existing.cancelled)
    ) {
      return this.#proxyHandle(existing)
    }
    if (options.replace !== false && existing) {
      this.cancel(options.key, 'replaced')
    }

    const target = this.#targetScheduler()
    const task: DelegatedDocumentTask = {
      key: options.key,
      options: options as EditorScheduleWorkOptions<unknown>,
      scheduledAt: nowMs(),
      scheduler: target,
      handle: null,
      started: false,
      cancelled: false,
    }
    this.#active.set(options.key, task)
    const handle = this.#scheduleOnTarget(target, task, task.options)
    if (task.scheduler === target) {
      task.handle = handle
      if (!handle.isActive() && this.#active.get(options.key) === task) {
        this.#active.delete(options.key)
      }
    }
    return this.#proxyHandle(task)
  }

  cancel(key: string, reason = 'cancelled'): void {
    const task = this.#active.get(key)
    if (!task) return
    task.cancelled = true
    this.#active.delete(key)
    task.scheduler.cancel(key, reason)
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    for (const task of Array.from(this.#active.values())) {
      task.cancelled = true
      this.#active.delete(task.key)
      task.scheduler.cancel(task.key, 'disposed')
    }
    this.#borrowed.length = 0
    this.#fallback?.dispose()
    this.#fallback = null
  }

  #targetScheduler(): EditorWorkScheduler {
    return this.#borrowed[0] ?? (this.#fallback ??= new EditorWorkScheduler())
  }

  #scheduleOnTarget(
    target: EditorWorkScheduler,
    task: DelegatedDocumentTask,
    options: EditorScheduleWorkOptions<unknown>,
  ): EditorScheduledWorkHandle {
    return target.schedule({
      ...options,
      run: (context) => {
        if (task.scheduler !== target || this.#active.get(task.key) !== task || task.cancelled) {
          return undefined
        }
        task.started = true
        return options.run(context)
      },
      apply: (result, context) => {
        if (task.scheduler !== target) return
        if (this.#active.get(task.key) === task) this.#active.delete(task.key)
        options.apply?.(result, context)
      },
      fail: (error, context) => {
        if (task.scheduler !== target) return
        if (this.#active.get(task.key) === task) this.#active.delete(task.key)
        options.fail?.(error, context)
      },
      cancel: () => {
        if (!task.cancelled) return
        options.cancel?.()
      },
    })
  }

  #proxyHandle(task: DelegatedDocumentTask): EditorScheduledWorkHandle {
    let fallbackSignal: PortableAbortSignal | null = null
    return {
      key: task.key,
      get token() {
        return task.handle?.token ?? -1
      },
      get signal() {
        if (task.handle) return task.handle.signal
        if (!fallbackSignal) {
          const controller = createPortableAbortController()
          if (task.cancelled) controller.abort('cancelled')
          fallbackSignal = controller.signal
        }
        return fallbackSignal
      },
      cancel: () => {
        if (task.cancelled) return
        task.cancelled = true
        if (this.#active.get(task.key) === task) this.#active.delete(task.key)
        if (task.handle) task.handle.cancel()
        else task.scheduler.cancel(task.key, 'handle-cancelled')
      },
      isActive: () =>
        !task.cancelled && this.#active.get(task.key) === task && (task.handle?.isActive() ?? true),
    }
  }
}
