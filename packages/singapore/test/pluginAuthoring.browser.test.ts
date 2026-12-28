import { afterEach, assert, beforeEach, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { find } from '@singapore-editor/find'
import {
  Editor,
  createEditorCapabilityToken,
  definePlugin,
  inlineReplacements,
  lineNumbers,
  textInput,
  type EditorDiagnostic,
  type EditorPlugin,
  type PluginInput,
  type PluginScope,
} from '@singapore-editor/singapore'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:480px;height:200px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  host.remove()
})

test.each(['scope', 'view'] as const)(
  'a removed plugin cannot reconcile a new document through its %s',
  (path) => {
    let retained!: PluginScope
    const plugin = definePlugin({
      name: 'example.reconcile',
      setup(scope) {
        retained = scope
      },
    })
    editor = new Editor(host, { defaultText: 'old', plugins: [plugin()] })
    const old = editor.getBufferSession()!.getSnapshot()
    const target = path === 'view' ? retained.view : retained
    editor.update({ plugins: [] })
    editor.setText('new')
    target.reconcile(old, [], { edits: [{ from: 0, to: 3, text: 'old' }] })
    expect(editor.getText()).toBe('new')
    expect(editor.getState().canUndo).toBe(false)
    editor.insertText('!')
    target.authorEdits((snapshot) => snapshot).dispose()
    expect(editor.undo()).toBe(true)
    expect(editor.getText()).toBe('new')
  },
)

test('retired views cannot select replacement text, get new controls or restyle the caret', () => {
  let retired!: PluginScope
  const old = definePlugin({
    name: 'example.retired',
    setup(scope) {
      retired = scope
      scope.cursorStyle('block')
    },
  })
  editor = new Editor(host, { defaultText: 'old', plugins: [old()] })
  editor.update({ plugins: [find()] })
  editor.setText('new')
  retired.view.setSelection(0, 3, 'old-selection')
  editor.insertText('!')
  expect(editor.getText()).toBe('new!')
  retired.view.setSelections([{ anchor: 0, head: 4 }], 'old-selections')
  expect(editor.getSelections()).toMatchObject([{ anchorOffset: 4, headOffset: 4 }])
  expect(editor.get(find)).not.toBeNull()
  expect(retired.view.get(find)).toBeNull()
  retired.cursorStyle('underline')
  expect(retired.view.scrollElement.dataset.editorCursorStyle).toBeUndefined()
})

test('cleanup cannot start authoring edits and erase undo history', () => {
  const plugin = definePlugin({
    name: 'example.cleanup',
    setup(scope) {
      return () => scope.view.authorEdits((snapshot) => snapshot).dispose()
    },
  })
  editor = new Editor(host, { defaultText: 'old', plugins: [plugin()] })
  editor.insertText('!')
  expect(editor.getState().canUndo).toBe(true)
  editor.update({ plugins: [] })
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('old')
})

test('typing skips a listener removed by an earlier listener in the same notification', async () => {
  const events: string[] = []
  const remover = definePlugin({
    name: 'example.remover',
    setup(scope) {
      scope.view.onDidType(() => editor.update({ plugins: [] }))
    },
  })
  const listener = definePlugin({
    name: 'example.listener',
    setup(scope) {
      scope.view.onDidType(() => events.push('typed'))
      scope.onDispose(() => events.push('disposed'))
    },
  })
  editor = new Editor(host, { defaultText: 'a', plugins: [remover(), listener()] })
  editor.focus()
  await userEvent.keyboard('x')
  expect(events).toEqual(['disposed'])
})

test('a text gate can retire the plugin requesting an insertion', () => {
  let insert!: () => boolean
  const writer = definePlugin({
    name: 'example.writer',
    setup(scope) {
      insert = () => scope.insertText('!')
      scope.textGate(() => {
        editor.update({ plugins: [] })
        return true
      })
    },
  })
  editor = new Editor(host, { defaultText: 'draft', plugins: [writer()] })
  expect(insert()).toBe(false)
  expect(editor.getText()).toBe('draft')
  expect(editor.undo()).toBe(false)
})

test('a text gate removed by an earlier gate cannot reject the keystroke', async () => {
  const events: string[] = []
  const remover = definePlugin({
    name: 'example.remove-gates',
    setup(scope) {
      scope.textGate(() => {
        editor.update({ plugins: [] })
        return true
      })
    },
  })
  const blocker = definePlugin({
    name: 'example.blocker',
    setup(scope) {
      scope.textGate(() => {
        events.push('checked')
        return false
      })
      scope.onDispose(() => events.push('disposed'))
    },
  })
  editor = new Editor(host, { defaultText: 'a', plugins: [remover(), blocker()] })
  editor.focus()
  await userEvent.keyboard('x')
  expect(events).toEqual(['disposed'])
  expect(editor.getText()).toBe('ax')
})

test('a watcher removed earlier in the same delivery is skipped', () => {
  const calls: number[] = []
  const plugin = definePlugin({
    name: 'example.subscriptions',
    setup(scope) {
      let second: { dispose(): void } | undefined
      scope.watch(textInput, () => second?.dispose())
      second = scope.watch(textInput, (text) => {
        calls.push(text.length)
        if (text.length > 1) throw new Error('removed subscription')
      })
    },
  })
  editor = new Editor(host, { defaultText: 'a', plugins: [plugin()] })
  editor.insertText('b')
  expect(calls).toEqual([1])
  expect(editor.inspect().plugins).toContain('example.subscriptions')
  expect(editor.inspect().diagnostics).toEqual([])
})

test('a failed setup on row resume cannot retire its new installation', () => {
  const control = createEditorCapabilityToken<string>('example.resumed')
  let resume = false
  const tool = definePlugin<{ label: string }>({
    name: control.id,
    requiresRows: true,
    restartOn: ['label'],
    setup(scope, options) {
      const label = options.get('label')
      if (resume && label === 'first') {
        editor.update({ plugins: [tool({ label: 'second' })] })
        throw new Error('retired setup')
      }
      scope.provideCapability(control, label)
    },
  })
  editor = new Editor(host, { defaultText: 'draft', plugins: [tool({ label: 'first' })] })
  expect(editor.get(control)).toBe('first')
  const pane = editor.mountContentView(document.createElement('div'), () => {})
  resume = true
  pane.dispose()
  expect(editor.get(control)).toBe('second')
  expect(editor.inspect().diagnostics).toEqual([])
  expect(editor.inspect().plugins).toContain(control.id)
})

test('a failed first watch releases its local subscription and all partial registrations', () => {
  const reports: EditorDiagnostic[] = []
  const calls: number[] = []
  const control = createEditorCapabilityToken<{ label: string }>('example.counter')
  let publish: () => void = () => {}
  let stops = 0
  const counter = definePlugin({
    name: 'example.counter',
    setup(scope) {
      scope.onDispose(() => stops++)
      scope.provideCapability(control, { label: 'count' })
      scope.command({ id: 'example.counter.add', title: 'Increment', run: () => true })
      const state = scope.state(1)
      publish = () => state.set(2)
      scope.watch(state.input, (value) => {
        calls.push(value)
        if (value === 1) throw new Error('private contents')
      })
    },
  })
  editor = new Editor(host, {
    plugins: [counter(), find()],
    onDiagnostic: (report) => reports.push(report),
  })
  publish()
  expect(calls).toEqual([1])
  expect(stops).toBe(1)
  expect(editor.get(control)).toBeNull()
  expect(editor.getCommandIds()).not.toContain('example.counter.add')
  expect(editor.get(find)).not.toBeNull()
  expect(editor.inspect().plugins).not.toContain('example.counter')
  expect(reports).toMatchObject([
    { code: 'PLUGIN_FAILED', plugin: 'example.counter', phase: 'setup' },
  ])
  expect(editor.inspect().diagnostics).toEqual(reports)
  expect(JSON.stringify(reports)).not.toContain('private contents')
  editor.update({ plugins: [counter(), find()] })
  expect(stops).toBe(1)
  expect(reports).toHaveLength(1)
  editor.update({ plugins: [] })
  expect(editor.inspect().diagnostics).toEqual([])
  editor.add(counter())
  expect(stops).toBe(2)
  expect(reports).toHaveLength(2)
})

test('a failed options watcher only removes its own plugin until its options change', () => {
  const reports: EditorDiagnostic[] = []
  const events: string[] = []
  const label = definePlugin<{ text: string }>({
    name: 'example.label',
    setup(scope, options) {
      scope.onDispose(() => events.push('stop'))
      options.watch('text', (value) => {
        events.push(value)
        if (value === 'bad') throw new Error('failed to draw label')
      })
    },
  })
  editor = new Editor(host, {
    defaultText: 'hello',
    onDiagnostic: (report) => reports.push(report),
  })
  const tools = editor.add([label({ text: 'one' }), find()])
  const controls = editor.get(find)
  expect(controls).not.toBeNull()
  tools.replace([label({ text: 'bad' }), find(), lineNumbers()])
  expect(editor.get(find)).toBe(controls)
  expect(gutterWidth()).toBeGreaterThan(0)
  expect(editor.inspect().plugins).not.toContain('example.label')
  expect(editor.inspect().diagnostics).toMatchObject([
    { code: 'PLUGIN_FAILED', plugin: 'example.label', phase: 'update' },
  ])
  editor.update({ fontSize: 18, plugins: [label({ text: 'bad' })] })
  expect(editor.inspect('fontSize').effective).toBe(18)
  expect(reports).toHaveLength(1)
  expect(events).toEqual(['one', 'bad', 'stop'])
  tools.dispose()
  expect(events).toEqual(['one', 'bad', 'stop'])
  editor.update({ plugins: [label({ text: 'two' })] })
  expect(editor.inspect().plugins).toContain('example.label')
  expect(editor.inspect().diagnostics).toEqual([])
  expect(events).toEqual(['one', 'bad', 'stop', 'two'])
  expect(editor.getText()).toBe('hello')
})

test('a throwing text watcher retires its plugin and a changed request recovers', () => {
  const control = createEditorCapabilityToken<string>('example.watch')
  const events: string[] = []
  const watch = definePlugin<{ label: string }>({
    name: control.id,
    setup(scope, options) {
      const name = options.get('label')
      scope.provideCapability(control, name)
      scope.onDispose(() => events.push('stop ' + name))
      scope.watch(textInput, (text) => {
        if (name === 'old' && text.length > 2) throw new Error('listener failed')
      })
    },
  })
  const reports: EditorDiagnostic[] = []
  editor = new Editor(host, {
    defaultText: 'a',
    plugins: [watch({ label: 'old' }), find()],
    onDiagnostic: (issue) => reports.push(issue),
  })
  expect(editor.get(control)).toBe('old')
  editor.replaceText('changed')
  expect(editor.get(control)).toBeNull()
  expect(editor.inspect().plugins).not.toContain(control.id)
  expect(reports).toMatchObject([{ code: 'PLUGIN_FAILED', plugin: control.id, phase: 'update' }])
  editor.update({ plugins: [watch({ label: 'old' }), find()] })
  expect(events).toEqual(['stop old'])
  expect(editor.get(find)).not.toBeNull()
  editor.update({ plugins: [watch({ label: 'new' }), find()] })
  expect(editor.get(control)).toBe('new')
  expect(editor.inspect().diagnostics).toEqual([])
})

test('a retired text watcher cannot fail the replacement it installed', () => {
  const control = createEditorCapabilityToken<string>('example.replacement')
  const watch = definePlugin<{ label: string }>({
    name: control.id,
    restartOn: ['label'],
    setup(scope, options) {
      const label = options.get('label')
      scope.provideCapability(control, label)
      scope.watch(textInput, (text) => {
        if (label !== 'first' || text.length !== 1) return
        editor.update({ plugins: [watch({ label: 'second' })] })
        throw new Error('retired')
      })
    },
  })
  editor = new Editor(host, { plugins: [watch({ label: 'first' })] })
  editor.insertText('x')
  expect(editor.get(control)).toBe('second')
  expect(editor.inspect().diagnostics).toEqual([])
  editor.update({ plugins: [watch({ label: 'second' })] })
  expect(editor.get(control)).toBe('second')
})

test('options kept by a retired scope cannot subscribe again', () => {
  const events: string[] = []
  let subscribe = () => {}
  const tool = definePlugin<{ label: string }>({
    name: 'example.late',
    requiresRows: true,
    setup(_scope, options) {
      subscribe = () => options.watch('label', (value) => events.push(value))
    },
  })
  editor = new Editor(host, { plugins: [tool({ label: 'first' })] })
  const stale = subscribe
  const pane = editor.mountContentView(document.createElement('div'), () => {})
  stale()
  pane.dispose()
  stale()
  subscribe()
  editor.update({ plugins: [tool({ label: 'second' })] })
  editor.update({ plugins: [] })
  subscribe()
  expect(events).toEqual(['first', 'second'])
})

test('a requested read-only projection protects the source through failure and conflict', () => {
  const reports: EditorDiagnostic[] = []
  const writes: boolean[] = []
  const article = definePlugin<{ mode: 'preview' | 'edit'; broken?: boolean }>({
    name: 'example.article',
    requiresReadOnly: ({ mode }) => mode === 'preview',
    setup(scope, options) {
      if (options.get('mode') !== 'preview') return
      writes.push(scope.insertText('must not enter the source'))
      if (options.get('broken')) throw new Error('failed to render')
    },
  })
  const broken = article({ mode: 'preview', broken: true })
  editor = new Editor(host, {
    defaultText: 'draft',
    plugins: [broken],
    onDiagnostic: (report) => reports.push(report),
  })
  expect(writes).toEqual([false])
  expect(editor.inspect().diagnostics).toMatchObject([{ code: 'PLUGIN_FAILED', phase: 'setup' }])
  expect(editor.inspect('readOnly')).toEqual({ requested: false, effective: true, holds: 1 })
  expect(editor.insertText('!')).toBe(false)
  const peer = editor.add(article({ mode: 'edit' }))
  expect(editor.inspect().diagnostics.map((issue) => issue.code)).toContain('PLUGIN_CONFLICT')
  editor.update({ readOnly: false })
  expect(editor.replaceText('wrong')).toBe(false)
  expect(editor.getText()).toBe('draft')
  editor.update({ plugins: [] })
  expect(editor.inspect('readOnly')).toEqual({ requested: false, effective: false, holds: 0 })
  expect(editor.inspect().diagnostics).toEqual([])
  expect(editor.insertText('!')).toBe(true)
  peer.replace(article({ mode: 'preview' }))
  expect(editor.insertText('x')).toBe(false)
  editor.update({ readOnly: true })
  peer.dispose()
  expect(editor.inspect('readOnly')).toEqual({ requested: true, effective: true, holds: 0 })
  expect(editor.getText()).toBe('draft!')
  expect(reports.filter((issue) => issue.code === 'PLUGIN_FAILED')).toHaveLength(1)
})

test('all requested protections apply before a live update and survive a failed watcher', () => {
  const writes: boolean[] = []
  const projected = definePlugin<{ locked: boolean }>({
    name: 'example.projection',
    requiresReadOnly: ({ locked }) => locked,
    setup(scope, options) {
      options.watch('locked', (locked) => {
        if (!locked) return
        writes.push(scope.insertText('corruption'))
        throw new Error('lost renderer')
      })
    },
  })
  editor = new Editor(host, { defaultText: 'draft', plugins: [projected({ locked: false })] })
  const group = editor.add(find())
  const lock = projected({ locked: true })
  editor.update({ plugins: [lock] })
  expect(writes).toEqual([false])
  expect(editor.inspect('readOnly').holds).toBe(1)
  expect(editor.inspect().plugins).not.toContain('example.projection')
  group.replace(lock)
  editor.update({ plugins: [] })
  expect(editor.insertText('x')).toBe(false)
  expect(writes).toEqual([false])
  group.dispose()
  expect(editor.insertText('y')).toBe(true)
  expect(editor.getText()).toBe('drafty')
})

test('a failed installation belongs to one editor and a replacement can recover in the same update', () => {
  const attempts: string[] = []
  const shared = definePlugin<{ label: string }>({
    name: 'example.title',
    setup(scope, options) {
      const label = options.get('label')
      attempts.push(label)
      if (scope.read(textInput).length === 0 && label === 'broken') throw new Error('missing text')
    },
  })
  const request = shared({ label: 'broken' })
  const second = document.createElement('div')
  second.style.cssText = host.style.cssText
  host.after(second)
  const other = new Editor(second, { defaultText: 'other', plugins: [request] })
  try {
    editor = new Editor(host, {
      onDiagnostic: (report) => {
        if (report.code === 'PLUGIN_FAILED')
          editor.update({ plugins: [shared({ label: 'working' })] })
      },
    })
    editor.update({ plugins: [request] })
    expect(attempts).toEqual(['broken', 'broken', 'working'])
    expect(editor.inspect().plugins).toContain('example.title')
    expect(editor.inspect().diagnostics).toEqual([])
    expect(other.inspect().plugins).toContain('example.title')
    expect(other.inspect().diagnostics).toEqual([])
  } finally {
    other.dispose()
    second.remove()
  }
})

test.each(['two owners', 'live update'])(
  'keeps a preview protected if its comparator throws during %s',
  (scenario) => {
    const reports: EditorDiagnostic[] = []
    const starts: string[] = []
    const article = definePlugin<{ mode: string }>({
      name: 'example.compare',
      requiresReadOnly: ({ mode }) => mode === 'preview',
      equals: {
        mode() {
          throw new Error('cannot compare modes')
        },
      },
      setup(_scope, options) {
        starts.push(options.get('mode'))
      },
    })
    const edit = article({ mode: 'source' })
    const preview = () => article({ mode: 'preview' })
    editor = new Editor(host, {
      defaultText: 'draft',
      plugins: [edit],
      onDiagnostic: (issue) => reports.push(issue),
    })
    const tools = editor.add(find())
    if (scenario === 'two owners') tools.replace([find(), preview()])
    else editor.update({ plugins: [preview()] })
    expect(editor.inspect('readOnly').effective).toBe(true)
    expect(editor.get(find)).not.toBeNull()
    expect(editor.inspect().plugins).not.toContain('example.compare')
    expect(starts).toEqual(['source'])
    if (scenario === 'two owners') {
      expect(reports).toMatchObject([
        { code: 'PLUGIN_CONFLICT', fix: expect.stringContaining('equals') },
      ])
      tools.dispose()
    } else {
      editor.update({ plugins: [preview()] })
      expect(reports).toMatchObject([{ code: 'PLUGIN_FAILED', phase: 'update' }])
      editor.update({ plugins: [edit] })
    }
    expect(editor.inspect('readOnly').effective).toBe(false)
    expect(editor.inspect().diagnostics).toEqual([])
    expect(starts).toEqual(['source', 'source'])
    expect(editor.getText()).toBe('draft')
  },
)

test('a named command reads live options and leaves the command list with its plugin', () => {
  const stamp = definePlugin<{ label: string }>({
    name: 'example.stamp',
    setup(scope, options) {
      scope.command({
        id: 'example.stamp.insert',
        title: 'Insert stamp',
        shortcut: 'Mod+Shift+I',
        run: () => scope.insertText(options.get('label')),
      })
    },
  })
  const id = 'example.stamp.insert'
  editor = new Editor(host, { defaultText: 'abc', plugins: [stamp({ label: 'X' })] })
  expect(editor.getContributedCommandDeclarations()).toContainEqual({
    id,
    title: 'Insert stamp',
    shortcut: 'Mod+Shift+I',
    mutates: true,
  })
  editor.setSelection(1, 2)
  expect(editor.dispatchCommand(id)).toBe(true)
  expect(editor.getText()).toBe('aXc')
  editor.update({ readOnly: true, plugins: [stamp({ label: 'Y' })] })
  expect(editor.dispatchCommand(id)).toBe(false)
  editor.update({ readOnly: false })
  expect(editor.dispatchCommand(id)).toBe(true)
  expect(editor.getText()).toBe('aXYc')
  editor.update({ plugins: [] })
  expect(editor.getCommandIds()).not.toContain(id)
  expect(editor.getContributedCommandDeclarations()).toEqual([])
  expect(editor.dispatchCommand(id)).toBe(false)
})

test('the Find factory identifies controls owned by one installed view', () => {
  editor = new Editor(host, { defaultText: 'two two' })
  expect(editor.get(find)).toBeNull()
  expect('openFind' in editor).toBe(false)
  const first = editor.add(find())
  const controls = editor.get(find)
  assert(controls)
  const shared = editor.add(find())
  expect(controls.open()).toBe(true)
  expect(controls.open()).toBe(true)
  expect(host.querySelectorAll('.editor-find-widget')).toHaveLength(1)
  first.dispose()
  expect(editor.get(find)).toBe(controls)
  expect(controls.close()).toBe(true)
  shared.dispose()
  expect(editor.get(find)).toBeNull()
  const again = editor.add(find())
  expect(editor.get(find)).not.toBe(controls)
  expect(controls.open()).toBe(false)
  expect(host.querySelector('.editor-find-widget')).toBeNull()
  again.dispose()
})

test('a command can own the first edit and undo on a bare editor', () => {
  const greeting = definePlugin({
    name: 'example.greeting',
    setup(scope) {
      scope.command({
        id: 'example.greeting.write',
        title: 'Greet',
        run: () => scope.insertText('hello'),
      })
    },
  })
  editor = new Editor(host, { plugins: [greeting()] })
  expect(editor.dispatchCommand('example.greeting.write')).toBe(true)
  expect(editor.getText()).toBe('hello')
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('')
})

test('plugin insertions wait for ordinary input to be available', async () => {
  const token = createEditorCapabilityToken<() => boolean>('example.insert')
  let allowed = false
  const plugin = definePlugin({
    name: token.id,
    setup(scope) {
      scope.textGate(() => allowed)
      scope.provideCapability(token, () => scope.insertText('!'))
      expect(scope.get(token)).toBeTypeOf('function')
    },
  })
  editor = new Editor(host, { defaultText: 'a', inputRoute: 'textarea', plugins: [plugin()] })
  const insert = editor.get(token)
  assert(insert)
  expect(insert()).toBe(false)
  allowed = true
  const input = editor.getInputElement()
  input.focus()
  input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  expect(insert()).toBe(false)
  input.dispatchEvent(new CompositionEvent('compositionend', { data: '語', bubbles: true }))
  await Promise.resolve()
  expect(insert()).toBe(true)
  expect(editor.getText()).toBe('a語!')
  editor.dispose()
  expect(editor.get(token)).toBeNull()
  expect(insert()).toBe(false)
})

test('a scoped insertion follows this view, live options and plugin lifetime', () => {
  const stamp = createEditorCapabilityToken<{ insert(): boolean }>('example.stamp')
  const timestamp = definePlugin<{ prefix: string }>({
    name: stamp.id,
    setup(scope, options) {
      scope.provideCapability(stamp, { insert: () => scope.insertText(options.get('prefix')) })
    },
  })
  const request = timestamp({ prefix: '!' })
  editor = new Editor(host, { defaultText: 'one two', plugins: [request] })
  const secondHost = document.createElement('div')
  secondHost.style.height = '100px'
  document.body.append(secondHost)
  const other = new Editor(secondHost, { defaultText: 'other', plugins: [request] })
  try {
    const controls = editor.get(stamp)
    assert(controls)
    expect(other.get(stamp)).not.toBe(controls)
    editor.setSelections([
      { anchor: 0, head: 3 },
      { anchor: 4, head: 7 },
    ])
    expect(controls.insert()).toBe(true)
    expect(editor.getText()).toBe('! !')
    expect(editor.undo()).toBe(true)
    expect(editor.getText()).toBe('one two')
    editor.update({ readOnly: true, plugins: [timestamp({ prefix: '?' })] })
    expect(controls.insert()).toBe(false)
    editor.update({ readOnly: false })
    expect(editor.get(stamp)).toBe(controls)
    expect(controls.insert()).toBe(true)
    expect(editor.getText()).toBe('? ?')
    editor.update({ plugins: [] })
    expect(editor.get(stamp)).toBeNull()
    expect(controls.insert()).toBe(false)
    expect(other.get(stamp)?.insert()).toBe(true)
    expect(other.getText()).toBe('other!')
  } finally {
    other.dispose()
    secondHost.remove()
  }
})

test('inline providers compose, update and leave the source and each other intact', () => {
  const first = inlineReplacements(
    () => [{ id: 'first', startIndex: 0, endIndex: 1, text: 'A', reveal: 'never' }],
    { trigger: 'edit' },
  )
  const second = definePlugin<{ label: string }>({
    name: 'test.second',
    setup(scope, options) {
      const registration = scope.inlineReplacements(
        () => [
          { id: 'second', startIndex: 2, endIndex: 3, text: options.get('label'), reveal: 'never' },
        ],
        { trigger: 'edit' },
      )
      options.watch('label', () => registration.invalidate())
    },
  })
  editor = new Editor(host, { defaultText: 'a b', plugins: [first] })
  const paint = () => host.querySelector('[data-editor-virtual-row="0"]')?.textContent
  const secondOwner = editor.add(second({ label: 'B' }))
  expect(paint()).toBe('A B')
  secondOwner.replace(second({ label: 'C' }))
  expect(paint()).toBe('A C')
  editor.update({ plugins: [] })
  expect(paint()).toBe('a C')
  secondOwner.dispose()
  expect(paint()).toBe('a b')
  expect(editor.getText()).toBe('a b')
  expect(editor.getState().canUndo).toBe(false)
})

test('a reusable plugin watches local options and cleans up once per view', () => {
  const events: string[] = []
  const counter = definePlugin<{ target: HTMLElement }>({
    name: 'test.counter',
    setup(scope, options) {
      events.push('start')
      const render = () => {
        options.get('target').textContent = String(scope.read(textInput).length)
      }
      scope.watch(textInput, render)
      options.watch('target', render)
      return () => events.push('stop')
    },
  })
  const first = document.createElement('output')
  const next = document.createElement('output')
  const otherHost = host.cloneNode() as HTMLElement
  host.after(otherHost)
  const request = counter({ target: first })
  editor = new Editor(host, { defaultText: 'a', plugins: [request] })
  const other = new Editor(otherHost, { defaultText: 'ab', plugins: [request] })
  try {
    expect(first.textContent).toBe('2')
    editor.update({ plugins: [counter({ target: first })] })
    editor.update({ plugins: [counter({ target: next })] })
    expect(next.textContent).toBe('1')
    editor.edit({ from: 0, to: 0, text: 'abc' })
    expect(next.textContent).toBe('4')
    expect(first.textContent).toBe('2')
    expect(events).toEqual(['start', 'start'])
    editor.update({ plugins: [] })
    other.edit({ from: 0, to: 0, text: 'z' })
    expect(first.textContent).toBe('3')
    expect(next.textContent).toBe('4')
    expect(events).toEqual(['start', 'start', 'stop'])
  } finally {
    other.dispose()
    otherHost.remove()
  }
  expect(events).toEqual(['start', 'start', 'stop', 'stop'])
})

test('configured requests compare all fields before changing options and only restart on declared keys', () => {
  const events: string[] = []
  const indicator = definePlugin<{ position: string; palette: { color: string }; worker: string }>({
    name: 'test.indicator',
    equals: { palette: (left, right) => left.color === right.color },
    restartOn: ['worker'],
    setup(scope, options) {
      events.push('start')
      options.watch('palette', (palette) =>
        events.push(options.get('position') + ' ' + palette.color),
      )
      scope.onDispose(() => events.push('stop'))
    },
  })
  const request = (color: string, position: string, worker = 'one') =>
    indicator({ palette: { color }, position, worker })
  editor = new Editor(host, { plugins: [request('red', 'left')] })
  editor.update({ plugins: [request('red', 'left')] })
  editor.update({ plugins: [request('blue', 'right')] })
  expect(events).toEqual(['start', 'left red', 'right blue'])
  editor.update({ plugins: [request('blue', 'right', 'two')] })
  expect(events).toEqual(['start', 'left red', 'right blue', 'stop', 'start', 'right blue'])
})

function gutterWidth() {
  return host.querySelector('.editor-virtualized-gutter')?.getBoundingClientRect().width ?? 0
}

test('inspection explains a setting change and individual plugin holds', () => {
  const article = definePlugin({
    name: 'test.article',
    setup(scope) {
      scope.requireReadOnly()
      scope.suspendWordWrap()
    },
  })
  editor = new Editor(host, { defaultText: 'text', fontSize: 16, wordWrap: true })
  const preview = editor.add(article())
  expect(editor.inspect('fontSize')).toEqual({
    requested: 16,
    effective: 16,
    source: 'constructor',
  })
  expect(editor.inspect('wordWrap')).toEqual({ requested: true, effective: false, holds: 1 })
  expect(editor.inspect('readOnly')).toEqual({ requested: false, effective: true, holds: 1 })
  editor.update({ fontSize: 14, readOnly: true, wordWrap: false })
  expect(editor.inspect('fontSize')).toEqual({ requested: 14, effective: 14, source: 'update' })
  preview.dispose()
  expect(editor.inspect('wordWrap')).toEqual({ requested: false, effective: false, holds: 0 })
  expect(editor.inspect('readOnly')).toEqual({ requested: true, effective: true, holds: 0 })
  editor.update({ fontSize: undefined })
  expect(editor.inspect('fontSize').source).toBe('stylesheet')
})

test.each(['first', 'last'])(
  'lineNumbers resolves configured and bare owners with the bare request %s',
  (order) => {
    const reports: EditorDiagnostic[] = []
    const bare = lineNumbers()
    const wide = lineNumbers({ minWidth: 80 })
    const plugins = order === 'first' ? [bare, wide] : [wide, bare]
    editor = new Editor(host, {
      defaultText: 'x',
      fontSize: 16,
      plugins,
      onDiagnostic: (report) => reports.push(report),
    })
    expect(gutterWidth()).toBe(80)
    const same = editor.add([lineNumbers({}), lineNumbers({ minWidth: 80 })])
    expect(host.querySelectorAll('.editor-virtualized-line-number')).toHaveLength(1)
    const conflict = editor.add(lineNumbers({ minWidth: 120 }))
    expect(host.querySelector('.editor-virtualized-line-number')).toBeNull()
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ code: 'PLUGIN_CONFLICT', plugin: 'line-gutter' })
    assert(reports[0]?.code === 'PLUGIN_CONFLICT')
    expect(reports[0].owners.length).toBeGreaterThanOrEqual(2)
    expect(editor.inspect().diagnostics).toEqual(reports)
    expect(editor.inspect().plugins).not.toContain('line-gutter')
    editor.update({ fontSize: 18, plugins })
    expect(reports).toHaveLength(1)
    conflict.dispose()
    expect(editor.inspect().diagnostics).toEqual([])
    expect(editor.inspect().plugins).toContain('line-gutter')
    expect(gutterWidth()).toBe(80)
    editor.update({ plugins: [bare] })
    expect(gutterWidth()).toBe(80)
    same.dispose()
    expect(gutterWidth()).toBeLessThan(80)
    expect(gutterWidth()).toBeGreaterThan(0)
    expect(editor.getText()).toBe('x')
  },
)

test('different plugin definitions with the same name cannot take over one another', () => {
  const events: string[] = []
  const define = (label: string) =>
    definePlugin({
      name: 'test.singleton',
      setup() {
        events.push(label)
        return () => events.push('stop ' + label)
      },
    })
  const a = define('a')
  const b = define('b')
  const reports: EditorDiagnostic[] = []
  editor = new Editor(host, { plugins: [a()], onDiagnostic: (report) => reports.push(report) })
  const group = editor.add(b())
  expect(events).toEqual(['a', 'stop a'])
  expect(reports.map((report) => report.code)).toEqual(['PLUGIN_CONFLICT'])
  group.replace([a(), a()])
  expect(events).toEqual(['a', 'stop a', 'a'])
  group.dispose()
  expect(events).toEqual(['a', 'stop a', 'a'])
})

test('malformed entries identify their nested location and preserve the working group', () => {
  editor = new Editor(host, { defaultText: 'x' })
  const tools = editor.add(lineNumbers())
  const recipe = { wordWrap: true, plugins: [lineNumbers()] }
  const group: readonly PluginInput[] = [false, [recipe as unknown as EditorPlugin]]
  expect(() => tools.replace(group)).toThrow(/plugins\[1\]\[0\]/)
  expect(gutterWidth()).toBeGreaterThan(0)
})
