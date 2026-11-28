import {
  createEditorTextBuffer,
  createEditorBufferSession,
  type TextEdit,
} from '@singapore-editor/core/document'
import { DocumentDelivery } from '@singapore-editor/core/internal/document-worker'
import { completeDocumentCleanup } from '../../editor/src/document/analysis/documentCleanup'
import {
  createShikiDocumentOperation,
  type ShikiWorkerOwner,
  type ShikiHighlighterSessionOptions,
} from '../src/workerClient'

export const readAll = (source: {
  readonly length: number
  readRange(start: number, end: number): string
}): string => source.readRange(0, source.length)

type FixtureOptions = Omit<
  ShikiHighlighterSessionOptions,
  'source' | 'initialRead' | 'runtimeSessionId'
> & {
  readonly text: string
  readonly runtimeSessionId?: string
}

let nextRuntime = 0

export function createHighlighterDocument(owner: ShikiWorkerOwner, options: FixtureOptions) {
  const buffer = createEditorTextBuffer(options.text)
  const view = createEditorBufferSession(buffer)
  const delivery = new DocumentDelivery(buffer, options.documentId)
  const unsubscribe = buffer.subscribe((event) => delivery.accept(event))
  const scope = delivery.createScope()
  const runtime = createShikiDocumentOperation(owner, {
    ...options,
    runtimeSessionId: options.runtimeSessionId ?? `fixture-${++nextRuntime}`,
    source: scope.source,
    initialRead: delivery.current()!,
  })
  if (!runtime) throw new TypeError('The configured worker must create its highlighter runtime')
  const run = () => runtime.analyze(delivery.current()!, new AbortController().signal)
  return {
    buffer,
    view,
    delivery,
    runtime,
    run,
    edit: (edits: readonly TextEdit[]) => {
      view.applyEdits(edits)
      return run()
    },
    undo: () => {
      view.undo()
      return run()
    },
    dispose: () =>
      completeDocumentCleanup([
        () => runtime.dispose(),
        () => scope.dispose(),
        unsubscribe,
        () => delivery.dispose(),
      ]),
  }
}
