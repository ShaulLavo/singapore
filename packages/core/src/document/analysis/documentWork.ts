import { createAbortError, type PortableAbortSignal } from '../../runtime/cancellation'
export function waitForDocumentWork<T>(
  result: Promise<T>,
  signal?: PortableAbortSignal,
): Promise<T> {
  if (!signal) return result
  if (signal.aborted) {
    void result.catch(() => undefined)
    return Promise.reject(createAbortError('Document work was superseded or released'))
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort)
      reject(createAbortError('Document work was superseded or released'))
    }
    signal.addEventListener('abort', abort, { once: true })
    void result.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
