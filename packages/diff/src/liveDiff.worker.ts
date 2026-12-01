import {
  applyLiveTextEdits,
  computeLiveDiffHunks,
  normalizeOriginalSource,
  type LiveDiffWorkerReply,
  type LiveDiffWorkerRequest,
  type NormalizedOriginal,
} from './liveDiffProtocol'

type WorkerScope = {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<LiveDiffWorkerRequest>) => void,
  ): void
  postMessage(message: LiveDiffWorkerReply): void
}

const workerScope = globalThis as unknown as WorkerScope

let currentBaselineGeneration = -1
let currentOriginal: NormalizedOriginal = { text: '', lineCount: 0, endsWithNewline: false }
let currentModifiedText = ''
let currentPath = ''

workerScope.addEventListener('message', (event) => {
  const request = event.data
  if (request.kind === 'init') {
    currentBaselineGeneration = request.baselineGeneration
    currentOriginal = normalizeOriginalSource(request.originalText)
    currentModifiedText = request.modifiedText
    currentPath = request.path
  } else if (request.baselineGeneration !== currentBaselineGeneration) {
    return
  } else if (request.kind === 'edit') {
    currentModifiedText = applyLiveTextEdits(currentModifiedText, request.edits)
  } else {
    currentModifiedText = request.modifiedText
  }

  const result = computeLiveDiffHunks(currentOriginal, currentModifiedText, currentPath)
  workerScope.postMessage({
    ...result,
    requestId: request.requestId,
    baselineGeneration: currentBaselineGeneration,
  })
})
