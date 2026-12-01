import type { TreeSitterWorkerRequest, TreeSitterWorkerResponse } from './types'

type WorkerMessageHandler = (event: MessageEvent<TreeSitterWorkerRequest>) => void

type WorkerScope = typeof globalThis & {
  onmessage?: WorkerMessageHandler
  postMessage?: (response: TreeSitterWorkerResponse, transfer?: Transferable[]) => void
}

const workerScope = globalThis as WorkerScope

const shouldInstallWorkerHandler = (): boolean => {
  if (typeof workerScope.postMessage !== 'function') return false
  return typeof document === 'undefined'
}

const createErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message
  return String(error)
}

const postBootstrapError = (event: MessageEvent<TreeSitterWorkerRequest>, error: string): void => {
  const request = event.data
  if (!request || typeof request.id !== 'number') return
  workerScope.postMessage?.({ id: request.id, ok: false, error })
}

// Keep the worker entry free of static runtime imports so dynamically imported worker chunks
// (scopeCompat, markdown, textStorageMaintainer) never import back into the worker entry URL.
// WebKit does not deduplicate static imports of a module worker's entry URL against its module
// map, which otherwise evaluates the entry twice with a fresh uninitialized runtime.
const installWorkerEntry = (): void => {
  const pendingEvents: MessageEvent<TreeSitterWorkerRequest>[] = []
  let activeHandler: WorkerMessageHandler | null = null
  let bootstrapError: string | null = null

  workerScope.onmessage = (event: MessageEvent<TreeSitterWorkerRequest>): void => {
    if (activeHandler) {
      activeHandler(event)
      return
    }
    if (bootstrapError !== null) {
      postBootstrapError(event, bootstrapError)
      return
    }
    pendingEvents.push(event)
  }

  // Defer the dynamic import by one microtask so wrapper worker entries (such as test fixtures
  // that statically import this entry and patch globals synchronously) finish evaluating first.
  void Promise.resolve()
    .then(() => import('./treeSitterWorkerMain'))
    .then(
      ({ handleTreeSitterWorkerMessage }) => {
        activeHandler = handleTreeSitterWorkerMessage
        workerScope.onmessage = handleTreeSitterWorkerMessage
        for (const event of pendingEvents.splice(0)) handleTreeSitterWorkerMessage(event)
      },
      (error: unknown) => {
        bootstrapError = createErrorMessage(error)
        for (const event of pendingEvents.splice(0)) postBootstrapError(event, bootstrapError)
      },
    )
}

if (shouldInstallWorkerHandler()) installWorkerEntry()
