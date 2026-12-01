import { expect, test, vi } from 'vitest'
import {
  createTreeSitterSyntaxProvider,
  createTreeSitterWorkerOwner,
} from '@singapore-editor/tree-sitter'
import { TYPESCRIPT_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/typescript'
import { retainHighlighter } from './fixtures/document'
import { createHighlightingService } from '../src/index'

function busyWorker() {
  const worker = new Worker(new URL('./fixtures/busy.worker.ts', import.meta.url), {
    type: 'module',
  })
  const started = new Promise<void>((resolve) => {
    worker.addEventListener('message', ({ data }) => {
      if (data.busy) resolve()
    })
  })
  return { worker, started }
}

test('normal browser-worker requests answer before idempotent owner disposal', async () => {
  const worker = new Worker(
    new URL('../../tree-sitter/src/treeSitter/treeSitter.worker.ts', import.meta.url),
    { type: 'module' },
  )
  const terminate = vi.spyOn(worker, 'terminate')
  const owner = createTreeSitterWorkerOwner({ workerFactory: () => worker })
  const provider = createTreeSitterSyntaxProvider({
    workerOwner: owner,
    theme: {
      current: () => ({ format: 'vscode', theme: 'fixture' }),
      resolveTheme: async () => ({
        name: 'fixture',
        colors: { 'editor.background': '#112233' },
      }),
    },
  })
  provider.registerLanguage(TYPESCRIPT_TREE_SITTER_LANGUAGE, { replace: true })
  const retained = retainHighlighter(provider, 'const a = 1')
  try {
    await expect(provider.loadTheme?.()).resolves.toMatchObject({ backgroundColor: '#112233' })
    const result = await retained.session.refresh(retained.buffer.getTextSnapshot())
    expect(result.theme).toMatchObject({ backgroundColor: '#112233' })
    await owner.awaitIdleFence()
    const disposal = owner.dispose()
    expect(owner.dispose()).toBe(disposal)
    await disposal
    expect(terminate).toHaveBeenCalledOnce()
    expect(owner.inspect()).toMatchObject({ lifecycle: 'disposed', pendingRequests: 0 })
  } finally {
    retained.dispose()
    await provider.dispose()
    worker.terminate()
  }
})

test('owner terminates a synchronously busy browser worker and settles its request and idle fence', async () => {
  const { worker, started } = busyWorker()
  const terminate = vi.spyOn(worker, 'terminate')
  const owner = createTreeSitterWorkerOwner({ workerFactory: () => worker })
  const provider = createTreeSitterSyntaxProvider({
    workerOwner: owner,
    theme: {
      current: () => ({ format: 'vscode', theme: 'fixture' }),
      resolveTheme: async () => ({ name: 'fixture' }),
    },
  })
  provider.registerLanguage(TYPESCRIPT_TREE_SITTER_LANGUAGE, { replace: true })
  const retained = retainHighlighter(provider, 'const a = 1')
  try {
    const result = retained.session
      .refresh(retained.buffer.getTextSnapshot())
      .catch((error: unknown) => error)
    await started
    const idle = owner.awaitIdleFence()
    const disposal = owner.dispose()
    expect(terminate).toHaveBeenCalledOnce()
    await disposal
    expect(await result).toBeInstanceOf(Error)
    await idle
    expect(owner.inspect()).toMatchObject({ lifecycle: 'disposed', pendingRequests: 0 })
  } finally {
    retained.dispose()
    await provider.dispose()
    worker.terminate()
  }
})

test('service disposal settles callers and idle while its browser worker cannot answer', async () => {
  const { worker, started } = busyWorker()
  const terminate = vi.spyOn(worker, 'terminate')
  const service = createHighlightingService({ treeSitterWorker: () => worker })
  try {
    const result = service
      .highlight('const a = 1', {
        language: 'typescript',
        theme: { format: 'vscode', definition: { name: 'fixture', colors: {}, tokenColors: [] } },
      })
      .catch((error: unknown) => error)
    await started
    const idle = service.awaitIdle()
    const disposal = service.dispose()
    expect(service.dispose()).toBe(disposal)
    expect(await result).toMatchObject({ code: 'disposed' })
    await vi.waitFor(() => expect(terminate).toHaveBeenCalledOnce())
    await disposal
    await idle
    expect(service.inspect()).toMatchObject({
      disposed: true,
      pendingHighlights: 0,
      treeSitter: null,
    })
  } finally {
    worker.terminate()
  }
})
