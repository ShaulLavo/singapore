import { createFoldingPlugin } from '../src/foldingPlugin'
import type { EditorPluginContext } from '../src/plugins'
import { createEditorSyntaxController } from '../src/editor/language/syntaxController'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createEditorBufferSession,
  createEditorTextBuffer,
  EditorWorkScheduler,
  createEmptySyntaxResult,
  type EditorSyntaxRuntime,
  type EditorWorkEvent,
} from '@singapore-editor/core'
import { Editor } from '../src/editor'
import { LatestAsyncRequest } from '../src/editor/latestAsyncRequest'
import { EditorSecondaryWorkScheduler } from '../src/editor/secondaryWorkScheduler'
import { createEditorStructuralOperation } from '@singapore-editor/core/internals'

import { resetEditorInstanceCount } from '../src/public/testing'

describe('shared EditorWorkScheduler per Editor', () => {
  const containers: HTMLElement[] = []
  const editors: Editor[] = []

  const mountEditor = (options?: ConstructorParameters<typeof Editor>[1]): Editor => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)
    const editor = new Editor(container, options)
    editors.push(editor)
    return editor
  }

  afterEach(() => {
    for (const editor of editors.splice(0)) editor.dispose()
    for (const container of containers.splice(0)) container.remove()
    resetEditorInstanceCount()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('does not queue a language check ahead of document work for an unrelated plugin', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const events: EditorWorkEvent[] = []
    const workScheduler = new EditorWorkScheduler({ onEvent: (event) => events.push(event) })
    const editor = mountEditor({ workScheduler, languageId: 'typescript', onDiagnostic() {} })
    editor.setText('source')
    await vi.runAllTimersAsync()
    expect(editor.inspect().diagnostics).toMatchObject([{ code: 'MISSING_LANGUAGE_PROVIDER' }])
    events.length = 0
    const plugin = editor.add(createFoldingPlugin())
    plugin.dispose()
    expect(events.some(({ key }) => key.endsWith('editor.diagnostics.language'))).toBe(false)
    workScheduler.dispose()
  })

  it('routes syntax, secondary work, document analysis, and input tasks through one shared scheduler', async () => {
    const events: EditorWorkEvent[] = []
    const workScheduler = new EditorWorkScheduler({
      onEvent: (event) => events.push(event),
    })

    const result = createEmptySyntaxResult()
    const runtime: EditorSyntaxRuntime = {
      foldingSupport: 'unsupported',
      analyze: async () => result,
      getResult: () => result,
      getTokens: () => [],
      getSnapshotVersion: () => 0,
      dispose: () => undefined,
    }
    let runtimeSessionId = ''

    const editor = mountEditor({
      workScheduler,
      plugins: [
        createFoldingPlugin(),
        {
          activate: (context) =>
            context.registerSyntaxProvider(
              {
                operation: createEditorStructuralOperation((ctx) => {
                  runtimeSessionId = ctx.runtimeSessionId
                  return runtime
                }),
              },
              createEditorSyntaxController,
            ),
        },
      ],
    })

    editor.setText('function demo() {\n  const x = 1\n}\n', { languageId: 'fixture' })
    await vi.waitFor(() => expect(editor.getState().syntaxStatus).toBe('ready'))

    // Trigger rapid typing (secondary feature work) and touch hold scheduling.
    editor.getInputElement().dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        data: 'a',
        inputType: 'insertText',
      }),
    )

    const scheduledKeys = new Set(
      events.filter((event) => event.type === 'scheduled').map((event) => event.key),
    )

    // Syntax request slot, document analysis runtime entry, and secondary feature work all share
    // the single injected EditorWorkScheduler instance.
    expect([...scheduledKeys].some((key) => key.includes('editor.syntax.document'))).toBe(true)
    expect([...scheduledKeys].some((key) => key.includes('editor.featureContributions'))).toBe(true)
    expect([...scheduledKeys].some((key) => key.includes('editor.fallbackFolds'))).toBe(true)
    expect(runtimeSessionId).not.toBe('')
    expect(scheduledKeys.has(runtimeSessionId)).toBe(true)

    workScheduler.dispose()
  })

  it('uses one EditorWorkScheduler instance across subsystems on the default simple API path', async () => {
    const schedulers = new Set<EditorWorkScheduler>()
    const originalSchedule = EditorWorkScheduler.prototype.schedule
    vi.spyOn(EditorWorkScheduler.prototype, 'schedule').mockImplementation(function (
      this: EditorWorkScheduler,
      options,
    ) {
      schedulers.add(this)
      return originalSchedule.call(this, options)
    })

    const result = createEmptySyntaxResult()
    const runtime: EditorSyntaxRuntime = {
      foldingSupport: 'unsupported',
      analyze: async () => result,
      getResult: () => result,
      getTokens: () => [],
      getSnapshotVersion: () => 0,
      dispose: () => undefined,
    }

    const editor = mountEditor({
      plugins: [
        createFoldingPlugin(),
        {
          activate: (context) =>
            context.registerSyntaxProvider(
              {
                operation: createEditorStructuralOperation(() => runtime),
              },
              createEditorSyntaxController,
            ),
        },
      ],
    })

    editor.setText('function simple() {\n  return 1\n}\n', { languageId: 'fixture' })
    await vi.waitFor(() => expect(editor.getState().syntaxStatus).toBe('ready'))

    editor.getInputElement().dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        data: 'x',
        inputType: 'insertText',
      }),
    )

    expect(schedulers.size).toBe(1)
  })

  it('arbitrates cross-subsystem deferred work by priority on the shared scheduler', () => {
    vi.useFakeTimers()
    const order: string[] = []
    const workScheduler = new EditorWorkScheduler()

    // Enqueue lower-priority tasks before higher-priority tasks in the same turn.
    workScheduler.schedule({
      key: 'text-storage:1',
      taskClass: 'idle-cache',
      defer: true,
      run: () => order.push('idle-storage'),
    })
    workScheduler.schedule({
      key: 'secondary.1:editor.fallbackFolds',
      taskClass: 'background-derived',
      defer: true,
      run: () => order.push('background-folds'),
    })
    workScheduler.schedule({
      key: 'syntax.1:editor.syntax.visibleRange',
      taskClass: 'viewport-derived',
      defer: true,
      run: () => order.push('viewport-syntax'),
    })
    workScheduler.schedule({
      key: 'editor.virtualizer.trailingScroll:1',
      taskClass: 'visible-render',
      defer: true,
      run: () => order.push('visible-render'),
    })

    vi.runAllTimers()

    expect(order).toEqual(['visible-render', 'viewport-syntax', 'background-folds', 'idle-storage'])
    workScheduler.dispose()
  })

  it('cancels a disposed editor tasks without colliding with or breaking a sibling editor on the same host scheduler', async () => {
    vi.useFakeTimers()
    const workScheduler = new EditorWorkScheduler()
    const updatesA: string[] = []
    const updatesB: string[] = []

    const editorA = mountEditor({
      workScheduler,
      defaultText: 'alpha',
      plugins: [
        {
          activate: (context) =>
            context.registerDecorationContribution({
              createContribution: () => ({
                handleEditorChange: (change) => {
                  if (change) updatesA.push(change.kind)
                },
                dispose: () => undefined,
              }),
            }),
        },
      ],
    })
    const editorB = mountEditor({
      workScheduler,
      defaultText: 'beta',
      plugins: [
        {
          activate: (context) =>
            context.registerDecorationContribution({
              createContribution: () => ({
                handleEditorChange: (change) => {
                  if (change) updatesB.push(change.kind)
                },
                dispose: () => undefined,
              }),
            }),
        },
      ],
    })

    updatesA.length = 0
    updatesB.length = 0

    // Both editors schedule debounced secondary feature work on the shared host scheduler.
    const typeIn = (editor: Editor, data: string) =>
      editor.getInputElement().dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          data,
          inputType: 'insertText',
        }),
      )
    typeIn(editorA, '1')
    typeIn(editorB, '2')

    // Dispose editorA before the debounce fires.
    editorA.dispose()

    await vi.advanceTimersByTimeAsync(250)

    // editorA's pending work was cancelled, while editorB's work ran cleanly without collision.
    expect(updatesA).toEqual([])
    expect(updatesB).toEqual(['edit'])

    // Shared host scheduler remains usable after editorA disposal.
    const followUp = vi.fn()
    workScheduler.schedule({
      key: 'host.followUp',
      taskClass: 'background-derived',
      defer: true,
      run: followUp,
    })
    vi.runAllTimers()
    expect(followUp).toHaveBeenCalledTimes(1)

    workScheduler.dispose()
  })

  it('keeps shared DocumentAnalysis running for a sibling view after the first view disposes its own scheduler', async () => {
    const buffer = createEditorTextBuffer('const a = 1\n')
    const analyzedLengths: number[] = []
    const result = createEmptySyntaxResult()
    const runtime: EditorSyntaxRuntime = {
      foldingSupport: 'unsupported',
      analyze: async (read) => {
        analyzedLengths.push(read.text.length)
        return result
      },
      getResult: () => result,
      getTokens: () => [],
      getSnapshotVersion: () => 0,
      dispose: () => undefined,
    }
    const syntaxPlugin = {
      activate: (context: EditorPluginContext) =>
        context.registerSyntaxProvider(
          {
            operation: createEditorStructuralOperation(() => runtime),
          },
          createEditorSyntaxController,
        ),
    }

    // Two editors with independent default schedulers sharing one underlying EditorTextBuffer.
    const editorA = mountEditor({ plugins: [syntaxPlugin] })
    const editorB = mountEditor({ plugins: [syntaxPlugin] })

    editorA.attachSession(createEditorBufferSession(buffer), {
      documentId: 'shared-doc',
      languageId: 'fixture',
    })
    editorB.attachSession(createEditorBufferSession(buffer), {
      documentId: 'shared-doc',
      languageId: 'fixture',
    })

    await vi.waitFor(() => expect(editorA.getState().syntaxStatus).toBe('ready'))
    await vi.waitFor(() => expect(editorB.getState().syntaxStatus).toBe('ready'))
    const initialCalls = analyzedLengths.length

    // Trigger an edit and immediately dispose editorA before deferred analysis completes,
    // verifying shared DocumentAnalysis migrates cleanly onto editorB's scheduler.
    editorB.edit([{ from: 0, to: 0, text: '// header\n' }])
    editorA.dispose()

    await vi.waitFor(() => expect(analyzedLengths.length).toBeGreaterThan(initialCalls))
    await vi.waitFor(() => expect(editorB.getState().syntaxStatus).toBe('ready'))

    // Subsequent edits in editorB continue analyzing without errors.
    const afterFirstEdit = analyzedLengths.length
    editorB.edit([{ from: 0, to: 0, text: '// line2\n' }])
    await vi.waitFor(() => expect(analyzedLengths.length).toBeGreaterThan(afterFirstEdit))
    expect(editorB.getState().syntaxStatus).toBe('ready')
  })

  it('handles synchronous view detach inside a scheduler scheduled callback without crashing shared analysis', async () => {
    const buffer = createEditorTextBuffer('const x = 1\n')
    const result = createEmptySyntaxResult()
    const runtime: EditorSyntaxRuntime = {
      foldingSupport: 'unsupported',
      analyze: async () => result,
      getResult: () => result,
      getTokens: () => [],
      getSnapshotVersion: () => 0,
      dispose: () => undefined,
    }
    const syntaxPlugin = {
      activate: (context: EditorPluginContext) =>
        context.registerSyntaxProvider(
          {
            operation: createEditorStructuralOperation(() => runtime),
          },
          createEditorSyntaxController,
        ),
    }

    let detachFirst = false
    let editorA!: Editor
    const schedulerA = new EditorWorkScheduler({
      onEvent: (event) => {
        if (detachFirst && event.type === 'scheduled') {
          detachFirst = false
          editorA.dispose()
        }
      },
    })
    const schedulerB = new EditorWorkScheduler()

    editorA = mountEditor({ workScheduler: schedulerA, plugins: [syntaxPlugin] })
    const editorB = mountEditor({ workScheduler: schedulerB, plugins: [syntaxPlugin] })

    editorA.attachSession(createEditorBufferSession(buffer), {
      documentId: 'reentrant-doc',
      languageId: 'fixture',
    })
    editorB.attachSession(createEditorBufferSession(buffer), {
      documentId: 'reentrant-doc',
      languageId: 'fixture',
    })
    await vi.waitFor(() => expect(editorB.getState().syntaxStatus).toBe('ready'))

    // Detach editorA synchronously from schedulerA's `scheduled` event during an edit.
    detachFirst = true
    editorB.edit([{ from: 0, to: 0, text: '// trigger\n' }])

    await vi.waitFor(() => expect(editorB.getState().syntaxStatus).toBe('ready'))
    schedulerA.dispose()
    schedulerB.dispose()
  })

  it('cancels an in-flight shared analysis task on an injected scheduler when the last sibling detaches', async () => {
    const buffer = createEditorTextBuffer('const neverSettles = 1\n')
    let runtimeSessionId = ''
    const eventsA: EditorWorkEvent[] = []
    const schedulerA = new EditorWorkScheduler({
      onEvent: (event) => eventsA.push(event),
    })
    const schedulerB = new EditorWorkScheduler()

    const result = createEmptySyntaxResult()
    const runtime: EditorSyntaxRuntime = {
      foldingSupport: 'unsupported',
      analyze: (_read, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
      getResult: () => result,
      getTokens: () => [],
      getSnapshotVersion: () => 0,
      dispose: () => undefined,
    }
    const syntaxPlugin = {
      activate: (context: EditorPluginContext) =>
        context.registerSyntaxProvider(
          {
            operation: createEditorStructuralOperation((ctx) => {
              runtimeSessionId = ctx.runtimeSessionId
              return runtime
            }),
          },
          createEditorSyntaxController,
        ),
    }

    const editorA = mountEditor({ workScheduler: schedulerA, plugins: [syntaxPlugin] })
    const editorB = mountEditor({ workScheduler: schedulerB, plugins: [syntaxPlugin] })

    editorA.attachSession(createEditorBufferSession(buffer), {
      documentId: 'inflight-doc',
      languageId: 'fixture',
    })
    editorB.attachSession(createEditorBufferSession(buffer), {
      documentId: 'inflight-doc',
      languageId: 'fixture',
    })

    // Wait until analysis has actually started on schedulerA.
    await vi.waitFor(() =>
      expect(
        eventsA.some((event) => event.key === runtimeSessionId && event.type === 'started'),
      ).toBe(true),
    )

    // Detach editorA first, then editorB (the final view). Final disposal must cancel the still-
    // running analysis task on schedulerA so it cannot leak on the host-injected scheduler.
    editorA.dispose()
    editorB.dispose()

    expect(
      eventsA.some(
        (event) =>
          event.key === runtimeSessionId &&
          event.type === 'cancelled' &&
          (event.reason === 'scope-released' || event.reason === 'disposed'),
      ),
    ).toBe(true)

    schedulerA.dispose()
    schedulerB.dispose()
  })

  it('does not start duplicate analyses when a view detaches synchronously from a scheduler started callback', async () => {
    const buffer = createEditorTextBuffer('const a = 1\n')
    let activeAnalyses = 0
    let maxConcurrentAnalyses = 0
    const resolvers: Array<() => void> = []
    const result = createEmptySyntaxResult()
    let lastStartedKeyOnA: string | null = null
    let analysisKey: string | null = null
    const runtime: EditorSyntaxRuntime = {
      foldingSupport: 'unsupported',
      analyze: () => {
        if (analysisKey === null && lastStartedKeyOnA !== null) {
          analysisKey = lastStartedKeyOnA
        }
        activeAnalyses += 1
        maxConcurrentAnalyses = Math.max(maxConcurrentAnalyses, activeAnalyses)
        return new Promise((resolve) => {
          resolvers.push(() => {
            activeAnalyses -= 1
            resolve(result)
          })
        })
      },
      getResult: () => result,
      getTokens: () => [],
      getSnapshotVersion: () => 0,
      dispose: () => undefined,
    }
    const operation = createEditorStructuralOperation(() => runtime)
    const syntaxPlugin = {
      activate: (context: EditorPluginContext) =>
        context.registerSyntaxProvider(
          {
            operation,
          },
          createEditorSyntaxController,
        ),
    }

    let triggerDetachOnStart = false
    let triggered = false
    let editorA!: Editor
    let editorB!: Editor
    const schedulerA = new EditorWorkScheduler({
      onEvent: (event) => {
        if (event.type === 'started') {
          lastStartedKeyOnA = event.key
        }
        if (triggerDetachOnStart && event.type === 'started' && event.key === analysisKey) {
          triggerDetachOnStart = false
          triggered = true
          editorA.dispose()
          editorB.edit([{ from: 0, to: 0, text: '// second\n' }])
        }
      },
    })
    const schedulerB = new EditorWorkScheduler()

    editorA = mountEditor({ workScheduler: schedulerA, plugins: [syntaxPlugin] })
    editorB = mountEditor({ workScheduler: schedulerB, plugins: [syntaxPlugin] })

    editorA.attachSession(createEditorBufferSession(buffer), {
      documentId: 'started-reentrant',
      languageId: 'fixture',
    })
    editorB.attachSession(createEditorBufferSession(buffer), {
      documentId: 'started-reentrant',
      languageId: 'fixture',
    })
    await vi.waitFor(() => expect(resolvers.length).toBeGreaterThan(0))
    expect(analysisKey).not.toBeNull()
    while (resolvers.length > 0) resolvers.shift()!()
    await vi.waitFor(() => expect(editorB.getState().syntaxStatus).toBe('ready'))

    maxConcurrentAnalyses = 0
    triggerDetachOnStart = true
    editorB.edit([{ from: 0, to: 0, text: '// first\n' }])
    await vi.waitFor(() => expect(resolvers.length).toBeGreaterThan(0))
    expect(triggered).toBe(true)
    expect(maxConcurrentAnalyses).toBe(1)
    while (resolvers.length > 0) resolvers.shift()!()
    await vi.waitFor(() => expect(editorB.getState().syntaxStatus).toBe('ready'))

    schedulerA.dispose()
    schedulerB.dispose()
  })

  it('keeps storage maintenance working on a shared buffer after its creating editor disposes', async () => {
    const editorA = mountEditor({ defaultText: 'a'.repeat(160_000) })
    const sharedSession = editorA.getBufferSession()
    expect(sharedSession).not.toBeNull()

    const editorB = mountEditor()
    editorB.attachSession(createEditorBufferSession(sharedSession!.buffer))
    editorA.dispose()

    editorB.edit({ from: 0, to: 140_000, text: '' })

    await vi.waitFor(
      () => expect(sharedSession!.buffer.getStorageMaintenanceStats().completed).toBeGreaterThan(0),
      { timeout: 3000 },
    )
  })

  it('cancels work cleanly when LatestAsyncRequest or EditorSecondaryWorkScheduler is disposed from a scheduled callback', async () => {
    vi.useFakeTimers()
    let request!: LatestAsyncRequest<string>
    let secondary!: EditorSecondaryWorkScheduler
    let disposeRequest = false
    let disposeSecondary = false
    const workScheduler = new EditorWorkScheduler({
      onEvent: (event) => {
        if (event.type !== 'scheduled') return
        if (disposeRequest) {
          disposeRequest = false
          request.dispose()
        }
        if (disposeSecondary) {
          disposeSecondary = false
          secondary.dispose()
        }
      },
    })

    request = new LatestAsyncRequest<string>({ scheduler: workScheduler })
    const requestRun = vi.fn(async () => 'should-not-run')
    const requestApply = vi.fn()
    disposeRequest = true
    request.schedule({ delayMs: 60_000, run: requestRun, apply: requestApply })
    expect(vi.getTimerCount()).toBe(0)

    secondary = new EditorSecondaryWorkScheduler(workScheduler)
    const secondaryRun = vi.fn()
    disposeSecondary = true
    secondary.schedule({ key: 'editor.featureContributions', delayMs: 60_000, run: secondaryRun })
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(100)
    expect(requestRun).not.toHaveBeenCalled()
    expect(requestApply).not.toHaveBeenCalled()
    expect(secondaryRun).not.toHaveBeenCalled()

    workScheduler.dispose()
  })

  it('does not run a replacement immediate LatestAsyncRequest disposed from its started callback', async () => {
    vi.useFakeTimers()
    let request!: LatestAsyncRequest<string>
    let disposeOnStart = false
    const workScheduler = new EditorWorkScheduler({
      onEvent: (event) => {
        if (disposeOnStart && event.type === 'started') {
          disposeOnStart = false
          request.dispose()
        }
      },
    })

    request = new LatestAsyncRequest<string>({ scheduler: workScheduler })
    const delayedRun = vi.fn(async () => 'delayed')
    const immediateRun = vi.fn(async () => 'immediate')
    const apply = vi.fn()

    request.schedule({ delayMs: 50, run: delayedRun, apply })
    disposeOnStart = true
    request.schedule({ delayMs: 0, defer: false, run: immediateRun, apply })

    await vi.advanceTimersByTimeAsync(100)
    expect(delayedRun).not.toHaveBeenCalled()
    expect(immediateRun).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    workScheduler.dispose()
  })
})
