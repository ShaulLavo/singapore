import type { EditorDisposable } from '@singapore-editor/core'
import {
  completeDocumentCleanup,
  type EditorDisposableStore,
} from '@singapore-editor/core/internals'

export function lifecycleDisposableFromResult(
  result: void | EditorDisposable | readonly EditorDisposable[],
  registrations: EditorDisposableStore,
): EditorDisposable | null {
  const disposable = disposableFromActivationResult(result)
  if (!disposable && registrations.size === 0) return null

  return disposableOnce(() => {
    completeDocumentCleanup([() => disposable?.dispose(), () => registrations.dispose()])
  })
}

function disposableFromActivationResult(
  result: void | EditorDisposable | readonly EditorDisposable[],
): EditorDisposable | null {
  if (!result) return null
  if (!isDisposableList(result)) return result

  return {
    dispose: () => disposeAll(result),
  }
}

function disposeAll(disposables: readonly EditorDisposable[]): void {
  const failures: unknown[] = []
  for (const disposable of disposables.toReversed()) {
    try {
      disposable.dispose()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw failures[0]
}

export function rollbackRegistrations(registrations: EditorDisposableStore): void {
  try {
    registrations.dispose()
  } catch {
    // The caller reports the original install or activation failure, not a rollback failure.
  }
}

export function disposableOnce(dispose: () => void): EditorDisposable {
  let disposed = false

  return {
    dispose() {
      if (disposed) return

      disposed = true
      dispose()
    },
  }
}

export function notifyRegistrationAdded(disposable: EditorDisposable, notify: () => void): void {
  try {
    notify()
  } catch (error) {
    disposable.dispose()
    throw error
  }
}

const isDisposableList = (
  value: EditorDisposable | readonly EditorDisposable[],
): value is readonly EditorDisposable[] => Array.isArray(value)
