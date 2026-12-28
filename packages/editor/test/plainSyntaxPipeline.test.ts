import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Editor } from '../src/editor'
import type { EditorDocumentContributions } from '@singapore-editor/core/internals'
import type {
  EditorInitialPaintEvent,
  EditorLogEvent,
  EditorPlugin,
  EditorPluginContext,
  EditorViewContributionContext,
} from '../src/plugins'

async function loadPackage() {
  vi.resetModules()
  const [factories, testing, pipeline, controller, operations, session] = await Promise.all([
    import('./factories/visibleEditor'),
    import('../src/public/testing'),
    import('../src/editor/language/syntaxPipeline'),
    import('../src/editor/language/syntaxController'),
    import('@singapore-editor/core/internals'),
    import('@singapore-editor/core'),
  ])
  testing.setHighlightRegistry(new Map())
  cleanups.push(() => testing.setHighlightRegistry(undefined))
  const STRING = { color: 'var(--editor-syntax-string)' }

  const highlighterPlugin = (
    length: number,
    binding:
      | false
      | Parameters<
          EditorPluginContext['registerHighlighter']
        >[1] = controller.createEditorSyntaxController,
    ready?: Promise<void>,
  ): EditorPlugin => {
    const operation = operations.createEditorHighlighterOperation(() => ({
      analyze: async () => {
        await ready
        return {
          tokens: session.EditorTokenStore.fromTokens([{ start: 0, end: length, style: STRING }]),
        }
      },
      dispose() {},
    }))
    return {
      activate(context) {
        if (binding) return context.registerHighlighter({ operation }, binding)
        Reflect.apply(context.registerHighlighter, context, [{ operation }])
      },
    }
  }

  const mount = (options: Parameters<typeof factories.createVisibleEditor>[1] = {}): Editor => {
    const container = document.createElement('div')
    document.body.append(container)
    const editor = factories.createVisibleEditor(container, options)
    cleanups.push(() => editor.dispose())
    return editor
  }

  return { pipeline, controller, session, highlighterPlugin, mount, STRING }
}

const cleanups: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Highlight', class extends Set<Range> {})
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const syntaxOf = (editor: Editor): unknown => Reflect.get(editor, 'syntax')

const paintPhases = (events: readonly EditorInitialPaintEvent[]) =>
  events.map((event) => [event.phase, 'status' in event ? event.status : undefined])

/** A plugin whose view contribution hands back its context, for the document receiver. */
function viewContextPlugin(contexts: EditorViewContributionContext[]): EditorPlugin {
  return {
    activate: (context) =>
      context.registerViewContribution({
        createContribution: (view) => {
          contexts.push(view)
          return { update: () => {}, dispose: () => {} }
        },
      }),
  }
}

test('an editor given only text runs without the syntax controller', async () => {
  const { mount, pipeline } = await loadPackage()
  const events: EditorInitialPaintEvent[] = []
  const editor = mount({ onInitialPaint: (event) => events.push(event) })
  editor.setText('const value = 1\n')
  await vi.advanceTimersByTimeAsync(200)

  expect(syntaxOf(editor)).toBeInstanceOf(pipeline.EditorPlainSyntax)
  expect(editor.getState().syntaxStatus).toBe('plain')
  expect(paintPhases(events)).toEqual([
    ['text', undefined],
    ['highlight-settled', 'plain'],
  ])
})

test('focus and extension setup leave providers idle until the first committed edit', async () => {
  const { mount, highlighterPlugin, STRING } = await loadPackage()
  const contexts: EditorViewContributionContext[] = []
  const paints: EditorInitialPaintEvent[] = []
  const editor = mount({ languageId: 'typescript', onInitialPaint: (event) => paints.push(event) })
  editor.focus()
  editor.setSelection(0)
  editor.edit([])
  editor.dispatchCommand('undo')
  editor.addPlugin(viewContextPlugin(contexts))
  editor.addPlugin(highlighterPlugin(1))
  await vi.advanceTimersByTimeAsync(200)
  const view = contexts[0]!
  expect(view.hasDocument()).toBe(false)
  expect(view.getDocumentContributions()).toBeNull()
  expect(paints).toEqual([])

  editor.edit({ from: 0, to: 0, text: 'x' })
  await vi.advanceTimersByTimeAsync(200)
  expect(view.hasDocument()).toBe(true)
  expect(view.getDocumentContributions()).not.toBeNull()
  expect(view.getSnapshot().tokens.toTokens()).toEqual([{ start: 0, end: 1, style: STRING }])
  expect(paintPhases(paints)).toEqual([
    ['text', undefined],
    ['highlight-settled', 'painted'],
  ])
})

test('tokens a host sets on a plain editor paint and follow edits', async () => {
  const { mount, pipeline, STRING } = await loadPackage()
  const editor = mount()
  editor.setText('const value = 1\n')
  editor.setTokens([{ start: 0, end: 5, style: STRING }])

  expect(syntaxOf(editor)).toBeInstanceOf(pipeline.EditorPlainSyntax)
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 0, end: 5, style: STRING }])
  expect(editor['view']['view'].overlays.tokens.toTokens()).toEqual([
    { start: 0, end: 5, style: STRING },
  ])

  editor.edit([{ from: 0, to: 0, text: '  ' }])
  await vi.advanceTimersByTimeAsync(200)
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 2, end: 7, style: STRING }])
})

test('a highlighter added to a plain editor takes the document over and paints it', async () => {
  const { mount, controller, highlighterPlugin, STRING } = await loadPackage()
  const events: EditorInitialPaintEvent[] = []
  const editor = mount({ onInitialPaint: (event) => events.push(event) })
  editor.setText('const value = 1\n')
  await vi.advanceTimersByTimeAsync(200)

  editor.addPlugin(highlighterPlugin(5))
  await vi.advanceTimersByTimeAsync(200)

  expect(syntaxOf(editor)).toBeInstanceOf(controller.EditorSyntaxController)
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 0, end: 5, style: STRING }])
  expect(editor['syntax'].initialHighlightStatus).toBe('painted')
  // The plain pipeline already announced the text paint, and it is not announced again.
  expect(events.filter((event) => event.phase === 'text')).toHaveLength(1)
  expect(events.at(-1)).toMatchObject({ phase: 'highlight-settled', status: 'painted' })
})

test('a highlighter added while the text paint is announced settles once, as painted', async () => {
  const { mount, controller, highlighterPlugin } = await loadPackage()
  const events: EditorInitialPaintEvent[] = []
  const statuses: string[] = []
  const editor: Editor = mount({
    onInitialPaint: (event) => {
      events.push(event)
      statuses.push(editor['syntax'].initialHighlightStatus)
      // Built here, so the editor is still on the plain pipeline when the text paint is announced.
      if (event.phase === 'text') editor.addPlugin(highlighterPlugin(5))
    },
  })
  editor.setText('const value = 1\n')
  expect(syntaxOf(editor)).toBeInstanceOf(controller.EditorSyntaxController)
  await vi.advanceTimersByTimeAsync(200)

  expect(paintPhases(events)).toEqual([
    ['text', undefined],
    ['highlight-settled', 'painted'],
  ])
  expect(statuses.at(-1)).toBe('painted')
})

test('a replacement highlighter ignores the removed provider’s pending controller', async () => {
  const { mount, controller, highlighterPlugin, pipeline, STRING } = await loadPackage()
  const stale = Promise.withResolvers<typeof controller.createEditorSyntaxController>()
  const current = Promise.withResolvers<typeof controller.createEditorSyntaxController>()
  const staleLoad = vi.fn(() => stale.promise)
  const staleFactory = vi.fn(controller.createEditorSyntaxController)
  const paints: EditorInitialPaintEvent[] = []
  const initial = highlighterPlugin(4, { load: staleLoad })
  const editor = mount({
    plugins: [initial],
    onInitialPaint: (event) => paints.push(event),
  })
  editor.setText('const value = 1\n')
  await vi.advanceTimersByTimeAsync(0)
  expect(staleLoad).toHaveBeenCalledTimes(1)
  expect(paintPhases(paints)).toEqual([['text', undefined]])

  editor.addPlugin(highlighterPlugin(5, { load: () => current.promise }))
  editor.removePlugin(initial)
  stale.resolve(staleFactory)
  await vi.advanceTimersByTimeAsync(0)
  expect(staleFactory).not.toHaveBeenCalled()
  expect(syntaxOf(editor)).toBeInstanceOf(pipeline.EditorPlainSyntax)
  expect(paintPhases(paints)).toEqual([['text', undefined]])

  current.resolve(controller.createEditorSyntaxController)
  await vi.advanceTimersByTimeAsync(200)
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 0, end: 5, style: STRING }])
  expect(paintPhases(paints)).toEqual([
    ['text', undefined],
    ['highlight-settled', 'painted'],
  ])
})

test('disposing the editor while its syntax controller is loading discards the factory', async () => {
  const { mount, controller, highlighterPlugin } = await loadPackage()
  const pending = Promise.withResolvers<typeof controller.createEditorSyntaxController>()
  const load = vi.fn(() => pending.promise)
  const create = vi.fn(controller.createEditorSyntaxController)
  const editor = mount({ plugins: [highlighterPlugin(5, { load })] })
  editor.setText('const value = 1\n')
  await vi.advanceTimersByTimeAsync(0)
  expect(load).toHaveBeenCalledTimes(1)

  editor.dispose()
  pending.resolve(create)
  await vi.advanceTimersByTimeAsync(200)
  expect(create).not.toHaveBeenCalled()
})

test('a reentrant edit during controller construction keeps the current document and paint order', async () => {
  const { mount, controller, highlighterPlugin, STRING } = await loadPackage()
  const paints: EditorInitialPaintEvent[] = []
  const ready = Promise.withResolvers<void>()
  const editor = mount({ onInitialPaint: (event) => paints.push(event) })
  const create: typeof controller.createEditorSyntaxController = (options) => {
    const syntax = controller.createEditorSyntaxController(options)
    editor.setText('const newer = 2\n')
    editor.setTokens([{ start: 6, end: 11, style: STRING }])
    return syntax
  }
  editor.setText('const older = 1\n')
  editor.addPlugin(highlighterPlugin(5, { load: async () => create }, ready.promise))
  await vi.advanceTimersByTimeAsync(0)

  expect(editor.materializeFullText()).toBe('const newer = 2\n')
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 6, end: 11, style: STRING }])
  ready.resolve()
  await vi.advanceTimersByTimeAsync(200)
  const currentPaints = paints.filter(
    (event) => event.documentGeneration === paints.at(-1)?.documentGeneration,
  )
  expect(paintPhases(currentPaints)).toEqual([
    ['text', undefined],
    ['highlight-settled', 'painted'],
  ])
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 0, end: 5, style: STRING }])
})

test('disposing during controller construction disposes the uninstalled controller', async () => {
  const { mount, controller, highlighterPlugin, pipeline } = await loadPackage()
  const paints: EditorInitialPaintEvent[] = []
  const editor = mount({ onInitialPaint: (event) => paints.push(event) })
  const dispose = vi.fn()
  const create: typeof controller.createEditorSyntaxController = (options) => {
    const syntax = controller.createEditorSyntaxController(options)
    const originalDispose = syntax.dispose.bind(syntax)
    syntax.dispose = () => {
      dispose()
      originalDispose()
    }
    editor.dispose()
    return syntax
  }
  editor.setText('const value = 1\n')
  editor.addPlugin(highlighterPlugin(5, { load: async () => create }))
  const phases = paintPhases(paints)
  await vi.advanceTimersByTimeAsync(200)

  expect(dispose).toHaveBeenCalledTimes(1)
  expect(syntaxOf(editor)).toBeInstanceOf(pipeline.EditorPlainSyntax)
  expect(paintPhases(paints)).toEqual(phases)
})

test('a highlighter registered without a controller factory reports an activation error', async () => {
  const { mount, pipeline, highlighterPlugin } = await loadPackage()
  const logged: EditorLogEvent[] = []
  const editor = mount({
    plugins: [{ activate: (context) => context.registerLogger((event) => logged.push(event)) }],
  })
  editor.setText('const value = 1\n')
  editor.addPlugin(highlighterPlugin(4, false))
  await vi.advanceTimersByTimeAsync(200)

  const failure = logged.find((event) => event.action === 'editor.plugin.activation_failed')
  expect(failure?.error?.message).toMatch(/createEditorSyntaxController/)
  expect(editor['pluginHost'].hasHighlighterProviders()).toBe(false)
  expect(syntaxOf(editor)).toBeInstanceOf(pipeline.EditorPlainSyntax)
})

test('a plain document has a live contribution receiver that outlives a highlighting peer', async () => {
  const { mount, session, highlighterPlugin } = await loadPackage()
  const buffer = session.createEditorTextBuffer('shared text')
  const plainContexts: EditorViewContributionContext[] = []
  const plain = mount({ plugins: [viewContextPlugin(plainContexts)] })
  plain.attachSession(session.createEditorBufferSession(buffer))
  const plainReceiver = plainContexts[0]!.getDocumentContributions()
  expect(plainReceiver).not.toBeNull()

  const peerContexts: EditorViewContributionContext[] = []
  const peer = mount({ plugins: [highlighterPlugin(3), viewContextPlugin(peerContexts)] })
  peer.attachSession(session.createEditorBufferSession(buffer))
  await vi.advanceTimersByTimeAsync(200)
  const shared: EditorDocumentContributions | null = peerContexts[0]!.getDocumentContributions()
  expect(shared).toBe(plainReceiver)
  peer.dispose()

  expect(plainContexts[0]!.getDocumentContributions()).toBe(shared)
  const owner = shared!.pin()
  expect(owner).not.toBeNull()
  owner?.dispose()
})

test('creating an operation does not install analysis in another editor', async () => {
  const first = await loadPackage()
  first.highlighterPlugin(2)
  const second = await loadPackage()
  const editor = second.mount()
  editor.setText('const value = 1\n')
  expect(syntaxOf(editor)).toBeInstanceOf(second.pipeline.EditorPlainSyntax)
  editor.addPlugin(second.highlighterPlugin(3))
  await vi.advanceTimersByTimeAsync(200)

  expect(syntaxOf(editor)).toBeInstanceOf(second.controller.EditorSyntaxController)
  expect(editor['syntax'].initialHighlightStatus).toBe('painted')
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 0, end: 3, style: second.STRING }])
})

test('an editor constructed with a highlighter starts on the full controller', async () => {
  const { mount, controller, highlighterPlugin, STRING } = await loadPackage()
  const editor = mount({ plugins: [highlighterPlugin(3)] })
  expect(syntaxOf(editor)).toBeInstanceOf(controller.EditorSyntaxController)

  editor.setText('const value = 1\n')
  await vi.advanceTimersByTimeAsync(200)
  expect(editor['syntax'].tokens.toTokens()).toEqual([{ start: 0, end: 3, style: STRING }])
})
