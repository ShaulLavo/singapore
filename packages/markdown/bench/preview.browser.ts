import { it, expect, vi } from 'vitest'
import { Editor } from '@singapore-editor/dom'
import { createEditorTextBuffer, createEditorBufferSession } from '@singapore-editor/core'
import { createMarkdownPlugin } from '@singapore-editor/markdown'
import {
  createHighlightingPlugin,
  createHighlightingService,
} from '../../highlighting/dist/index.js'
import { readMarkdownPresentation } from '@singapore-editor/tree-sitter'
import '../../editor/src/style.css'
import { ArticleUpdate } from '../dist/articleUpdate.js'

function host() {
  const node = document.createElement('div')
  node.style.cssText = 'width:420px;height:320px'
  document.body.append(node)
  return node
}
const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))

function recordPaint(pending: number[], latencies: number[]) {
  const now = performance.now()
  for (const start of pending.splice(0)) latencies.push(now - start)
}

async function replay(source: Editor, count: number) {
  const latencies: number[] = []
  const pending: number[] = []
  for (let i = 0; i < count; i++) {
    pending.push(performance.now())
    source.edit({ from: 2, to: 3, text: i % 2 ? 'A' : 'B' })
    for (let tick = 0; tick < 3; tick++) {
      await frame()
      if (pending.length && source.getSyntaxRecords()) recordPaint(pending, latencies)
    }
  }
  await expect.poll(() => Boolean(source.getSyntaxRecords()), { interval: 1 }).toBe(true)
  await frame()
  const end = performance.now()
  for (const start of pending) latencies.push(end - start)
  return latencies.toSorted((a, b) => a - b)[Math.ceil(count * 0.95) - 1]!
}

const cases = [32768, 131072].flatMap((size) => [true, false].map((shared) => ({ size, shared })))
it.each(cases)('typing at $size units with shared service $shared', async ({ size, shared }) => {
  const service = createHighlightingService({ preloadLanguages: () => [] })
  const preset = () => createHighlightingPlugin({ service })
  const left = host()
  const right = host()
  const source = new Editor(left, {
    plugins: [preset(), createMarkdownPlugin({ mode: 'source', authoring: true })],
  })
  const text = (
    '# A heading\n\n' + '**dense** [link](./test) and *prose* with `code`.\n\n'.repeat(size / 48)
  ).slice(0, size)
  const buffer = createEditorTextBuffer(text)
  source.attachSession(createEditorBufferSession(buffer), { languageId: 'markdown' })
  const baseline = await measureReady(source)
  const plugin = createMarkdownPlugin({ mode: 'preview' })
  const preview = new Editor(right, { plugins: shared ? [preset(), plugin] : [plugin] })
  try {
    let domMs = 0
    const render = ArticleUpdate.prototype.render
    vi.spyOn(ArticleUpdate.prototype, 'render').mockImplementation(function (
      this: ArticleUpdate,
      ...args
    ) {
      const began = performance.now()
      render.apply(this, args)
      domMs = performance.now() - began
    })
    const start = performance.now()
    preview.attachSession(createEditorBufferSession(buffer), { languageId: 'markdown' })
    await expect
      .poll(() => Boolean(right.querySelector('[data-ready]')), { interval: 1 })
      .toBe(true)
    const initial = performance.now() - start
    const initialDOM = domMs
    const before = performance.now()
    const tree = await readMarkdownPresentation(preview.getSyntaxRecords()!.data, 'ended')
    const roundTrip = performance.now() - before
    const split = await measureReady(source)
    await expect
      .poll(() => right.querySelector('[data-ready] article h1')?.textContent)
      .toBe('A heading')
    console.log(
      JSON.stringify({
        size,
        shared,
        initial,
        initialDOM,
        extraction: tree?.extractionMs,
        roundTrip,
        baseline,
        split,
        delta: split - baseline,
      }),
    )
    expect(split - baseline).toBeLessThanOrEqual(16)
  } finally {
    vi.restoreAllMocks()
    preview.dispose()
    source.dispose()
    left.remove()
    right.remove()
    await service.dispose()
  }
})

async function measureReady(source: Editor) {
  await expect.poll(() => Boolean(source.getSyntaxRecords())).toBe(true)
  await replay(source, 12)
  return replay(source, 200)
}
