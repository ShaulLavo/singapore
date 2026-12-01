import type { TreeSitterWorkerRequest } from './types'

type WorkerMessageHandler = (event: MessageEvent<TreeSitterWorkerRequest>) => void

type WorkerScope = typeof globalThis & {
  onmessage?: WorkerMessageHandler
  postMessage?: unknown
}

const workerScope = globalThis as WorkerScope

const shouldInstallWorkerHandler = (): boolean => {
  if (typeof workerScope.postMessage !== 'function') return false
  return typeof document === 'undefined'
}

const crashWorkerBootstrap = (error: unknown): void => {
  if (typeof globalThis.reportError === 'function') {
    globalThis.reportError(error)
    return
  }
  if (typeof MessageChannel === 'function') {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      channel.port2.close()
      throw error
    }
    channel.port2.postMessage(undefined)
    return
  }
  throw error
}

// Keep the worker entry free of static runtime imports so dynamically imported worker chunks
// (scopeCompat, markdown, textStorageMaintainer) never import back into the worker entry URL.
// WebKit does not deduplicate static imports of a module worker's entry URL against its module
// map, which otherwise evaluates the entry twice with a fresh uninitialized runtime.
const installWorkerEntry = (): void => {
  const pendingEvents: MessageEvent<TreeSitterWorkerRequest>[] = []
  let activeHandler: WorkerMessageHandler | null = null

  workerScope.onmessage = (event: MessageEvent<TreeSitterWorkerRequest>): void => {
    if (activeHandler) {
      activeHandler(event)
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
        pendingEvents.length = 0
        crashWorkerBootstrap(error)
      },
    )
}

if (shouldInstallWorkerHandler()) installWorkerEntry()
