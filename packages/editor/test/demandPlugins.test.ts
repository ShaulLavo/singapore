import { afterEach, expect, test, vi } from 'vitest'

import { createPlugin } from '../src/createPlugin'
import { definePlugin } from '../src/definePlugin'
import type { Editor } from '../src/editor/Editor'
import {
  createEditorLanguageFeatureToken,
  type EditorDemandPluginLoader,
  type EditorLanguageFeatureToken,
  type EditorPlugin,
} from '../src/plugins'
import { createVisibleEditor } from './factories/visibleEditor'

const id = 'test.demand'
const command = 'test.demand.command'
const namedDemand = createEditorLanguageFeatureToken<object>(id)
const editors: Editor[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
})

test('the command comes and goes with the last provider in its own editor', () => {
  const load = vi.fn(() => commandPlugin)
  const demand = createEditorLanguageFeatureToken<object>(id, load)
  const editor = mount()
  editor.setKeymap({ packs: [], bindings: [{ keys: 'Control+L', command }] })
  expect(pressCommand(editor)).toBe(false)
  expect(load).not.toHaveBeenCalled()

  const namedOnly = editor.add(participant(namedDemand))
  const other = mount([participant(namedDemand)])
  expect(pressCommand(editor)).toBe(false)
  expect(load).not.toHaveBeenCalled()

  const scoped = editor.add(participant(demand))
  expect(pressCommand(editor)).toBe(true)
  expect(other.dispatchCommand(command)).toBe(false)
  expect(load).toHaveBeenCalledOnce()

  scoped.dispose()
  expect(editor.dispatchCommand(command)).toBe(true)
  namedOnly.dispose()
  expect(editor.dispatchCommand(command)).toBe(false)
})

test.each(['direct', 'dependency'])('demand shares and protects a %s read-only request', (path) => {
  const writes: boolean[] = []
  const lock = definePlugin({
    name: 'test.automatic',
    requiresReadOnly: true,
    setup(scope) {
      writes.push(scope.insertText('!'))
    },
  })
  const factory = () =>
    path === 'direct' ? lock() : createPlugin({ name: 'test.consumer', uses: [lock()] })
  const demand = createEditorLanguageFeatureToken<object>(id, () => factory)
  const editor = mount()
  const source = editor.add(participant(demand))
  expect(writes).toEqual([false])
  expect(editor.getText()).toBe('alpha')
  expect(editor.inspect('readOnly').holds).toBe(1)
  const direct = editor.add(lock())
  source.dispose()
  expect(writes).toEqual([false])
  expect(editor.inspect('readOnly').holds).toBe(1)
  direct.dispose()
  expect(editor.inspect('readOnly').holds).toBe(0)
})

test('a synchronous demand protects later setup and takes over an outgoing hold', () => {
  const lock = definePlugin({ name: 'test.demand-lock', requiresReadOnly: true, setup() {} })
  const demand = createEditorLanguageFeatureToken<object>(id, () => lock)
  const prior = definePlugin({ name: 'test.prior', requiresReadOnly: true, setup() {} })
  const states: string[] = []
  const writes: boolean[] = []
  const writer = definePlugin({
    name: 'test.writer',
    setup(scope) {
      writes.push(scope.insertText('!'))
    },
  })
  const host = document.createElement('div')
  document.body.append(host)
  const editor = createVisibleEditor(host, {
    defaultText: 'draft',
    plugins: [prior()],
    onStateChange: (state) => states.push(state.editability),
  })
  editors.push(editor)
  editor.update({ plugins: [participant(demand), writer()] })
  expect(states).not.toContain('editable')
  expect(writes).toEqual([false])
  expect(editor.inspect('readOnly').holds).toBe(1)
  editor.update({ plugins: [] })
  expect(editor.inspect('readOnly').holds).toBe(0)
  editor.update({ plugins: [participant(demand), writer()] })
  expect(writes).toEqual([false, false])
  expect(editor.getText()).toBe('draft')
})

test('synchronous demand during construction mounts one view contribution', () => {
  const view = vi.fn()
  const dispose = vi.fn()
  const demand = createEditorLanguageFeatureToken<object>(
    id,
    () => () =>
      createPlugin({
        name: 'test.initial-view',
        view: (scope) => {
          view()
          scope.onDispose(dispose)
        },
      }),
  )
  const editor = mount([participant(demand)])
  expect(view).toHaveBeenCalledOnce()
  editor.update({ plugins: [] })
  expect(dispose).toHaveBeenCalledOnce()
})

test('two editors share the pending factory load and get independent plugin instances', async () => {
  const pending = Promise.withResolvers<() => EditorPlugin>()
  const load = vi.fn(() => pending.promise)
  const dispose = vi.fn()
  const create = vi.fn(() => {
    let ran = false
    return commandPlugin(() => {
      const firstRun = !ran
      ran = true
      return firstRun
    }, dispose)
  })
  const demand = createEditorLanguageFeatureToken<object>(id, load)
  const first = mount([participant(demand)])
  const second = mount([participant(demand)])
  expect(load).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()

  pending.resolve(create)
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2))
  expect(first.dispatchCommand(command)).toBe(true)
  expect(first.dispatchCommand(command)).toBe(false)
  expect(second.dispatchCommand(command)).toBe(true)

  first.update({ plugins: [] })
  expect(dispose).toHaveBeenCalledOnce()
  const readded = first.add(participant(demand))
  expect(load).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledTimes(3)
  expect(first.dispatchCommand(command)).toBe(true)
  readded.dispose()
  second.dispose()
  expect(dispose).toHaveBeenCalledTimes(3)
})

test('removal, readdition, and disposal while loading affect only the current demand', async () => {
  const pending = Promise.withResolvers<() => EditorPlugin>()
  const create = vi.fn(() => commandPlugin())
  const demand = createEditorLanguageFeatureToken<object>(id, () => pending.promise)
  const removed = mount([participant(demand)])
  const destroyed = mount([participant(demand)])
  const readded = mount([participant(demand)])
  removed.update({ plugins: [] })
  destroyed.dispose()
  readded.update({ plugins: [] })
  readded.update({ plugins: [participant(demand)] })

  pending.resolve(create)
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
  expect(readded.dispatchCommand(command)).toBe(true)
  expect(removed.dispatchCommand(command)).toBe(false)
})

test('a rejected load is reported only to surviving demand and can be retried', async () => {
  const pending = Promise.withResolvers<() => EditorPlugin>()
  const failures = vi.fn()
  const removedFailures = vi.fn()
  const reportTo = (report: (error: unknown) => void): EditorPlugin => ({
    activate: (context) =>
      context.registerLogger((event) => {
        if (event.action === 'editor.plugin.install_failed') report(event.error?.message)
      }),
  })
  const load = vi.fn<EditorDemandPluginLoader>(() => commandPlugin)
  load.mockReturnValueOnce(pending.promise)
  const demand = createEditorLanguageFeatureToken<object>(id, load)
  const editor = mount([participant(demand), reportTo(failures)])
  const removed = mount([reportTo(removedFailures)])
  removed.add(participant(demand)).dispose()

  pending.reject(new Error('load failed'))
  await vi.waitFor(() => expect(failures).toHaveBeenCalledWith('load failed'))
  expect(removedFailures).not.toHaveBeenCalled()
  expect(editor.dispatchCommand(command)).toBe(false)
  editor.add(participant(demand))
  expect(load).toHaveBeenCalledTimes(2)
  expect(editor.dispatchCommand(command)).toBe(true)
})

test('a feature that removes its own demand during activation is disposed', async () => {
  const pending = Promise.withResolvers<() => EditorPlugin>()
  const demand = createEditorLanguageFeatureToken<object>(id, () => pending.promise)
  const editor = mount()
  const registration = editor.add(participant(demand))
  const dispose = vi.fn()

  pending.resolve(() => ({
    activate: () => {
      registration.dispose()
      return { dispose }
    },
  }))
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  editor.dispose()
  expect(dispose).toHaveBeenCalledOnce()
})

test('returning demand during activation waits for the displaced plugin to release its command', async () => {
  const pending = Promise.withResolvers<() => EditorPlugin>()
  const demand = createEditorLanguageFeatureToken<object>(id, () => pending.promise)
  const editor = mount()
  const registration = editor.add(participant(demand))
  const dispose = vi.fn()
  const create = vi.fn(() => commandPlugin())
  create.mockImplementationOnce(() =>
    createPlugin({
      name: id,
      commands: [{ id: command, title: 'Displaced command', mutates: false }],
      view: (scope) => {
        scope.handle(command, () => false)
        scope.onDispose(dispose)
        registration.dispose()
        editor.add(participant(demand))
      },
    }),
  )

  pending.resolve(create)
  await vi.waitFor(() => expect(editor.dispatchCommand(command)).toBe(true))
  expect(create).toHaveBeenCalledTimes(2)
  expect(dispose).toHaveBeenCalledOnce()
})

test('disposing the editor during a feature activation releases that activation', async () => {
  const pending = Promise.withResolvers<() => EditorPlugin>()
  const demand = createEditorLanguageFeatureToken<object>(id, () => pending.promise)
  const editor = mount([participant(demand)])
  const dispose = vi.fn()

  pending.resolve(() => ({
    activate: () => {
      editor.dispose()
      return { dispose }
    },
  }))
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
})

test('disposing the editor during a feature install stops activation', async () => {
  const pending = Promise.withResolvers<() => EditorPlugin>()
  const demand = createEditorLanguageFeatureToken<object>(id, () => pending.promise)
  const editor = mount([participant(demand)])
  const activate = vi.fn()
  const dispose = vi.fn()

  pending.resolve(() => ({
    install: () => {
      editor.dispose()
      return { dispose }
    },
    activate,
  }))
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  expect(activate).not.toHaveBeenCalled()
})

function participant(token: EditorLanguageFeatureToken<object>): EditorPlugin {
  return {
    name: 'test.participant',
    activate: (context) =>
      context.registerCapabilityContribution({
        createContribution: (scope) => scope.registerProvider(token, { language: '*' }, {}),
      }),
  }
}

function commandPlugin(run = () => true, dispose?: () => void): EditorPlugin {
  return createPlugin({
    name: id,
    commands: [{ id: command, title: 'Run demanded command', mutates: false }],
    view: (scope) => {
      scope.handle(command, run)
      if (dispose) scope.onDispose(dispose)
    },
  })
}

function mount(plugins: readonly EditorPlugin[] = []): Editor {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = createVisibleEditor(host, { plugins })
  editor.setText('alpha')
  editors.push(editor)
  return editor
}

function pressCommand(editor: Editor): boolean {
  const event = new KeyboardEvent('keydown', {
    key: 'l',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  })
  editor.getInputElement().dispatchEvent(event)
  return event.defaultPrevented
}
