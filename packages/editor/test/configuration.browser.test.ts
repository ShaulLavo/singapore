import { afterEach, beforeEach, expect, it } from 'vitest'
import { commands } from 'vitest/browser'
import { createEditorBufferSession } from '@singapore-editor/core'
import type { MarkdownMode } from '../../markdown/src/plugin'
import {
  Editor,
  createEditorCapabilityToken,
  createPlugin,
  definePlugin,
  createEditorDocumentOptionSync,
  type EditorPlugin,
  type EditorViewSnapshot,
} from '../src'
import { createPluginFactory } from '../src/editor/configuration/pluginRequests'
import { APPLY_BINDING_OPTIONS } from '../src/editor/configuration/editorConfiguration'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofImeComposition: (
      text: string,
      replacement?: readonly [number, number] | null,
    ) => Promise<void>
    proofInsertText: (text: string) => Promise<void>
  }
}

let host: HTMLElement
let editor: Editor | undefined

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'width:440px;height:180px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  editor = undefined
  host.remove()
})

it.each(['update', 'binding'] as const)(
  'hands off read-only without publishing an editable state during %s',
  (source) => {
    const states: string[] = []
    const preview = definePlugin({ name: 'test.preview', requiresReadOnly: true, setup() {} })
    editor = new Editor(host, {
      readOnly: true,
      defaultText: 'draft',
      onStateChange(state) {
        if (state.editability === 'editable') states.push(editor!.getText())
      },
    })
    const patch = { readOnly: false, plugins: [preview()] }
    if (source === 'update') editor.update(patch)
    else editor[APPLY_BINDING_OPTIONS](patch)
    expect(states).toEqual([])
    expect(editor.inspect('readOnly')).toEqual({ requested: false, effective: true, holds: 1 })
    editor.update({ readOnly: true, plugins: [] })
    expect(states).toEqual([])
    expect(editor.inspect('readOnly')).toEqual({ requested: true, effective: true, holds: 0 })
    editor.update({ readOnly: false })
    expect(states).toEqual(['draft'])
  },
)

it('validates a binding plugin list before changing settings and restores removed controls', () => {
  editor = new Editor(host, { readOnly: true, tabMovesFocus: true })
  const bad = [{} as EditorPlugin]
  expect(() => editor![APPLY_BINDING_OPTIONS]({ readOnly: false, plugins: [bad] })).toThrow(
    /plugins/,
  )
  expect(editor.inspect('readOnly').effective).toBe(true)
  expect(editor.isTabMovesFocusEnabled()).toBe(true)
  editor[APPLY_BINDING_OPTIONS]({})
  expect(editor.inspect('readOnly').effective).toBe(false)
  expect(editor.isTabMovesFocusEnabled()).toBe(false)
})

it('infers the language after a plugin queues another plugin during initial setup', () => {
  const grammar = { name: 'test.typescript', primaryLanguage: { id: 'typescript' }, activate() {} }
  const replace = createPlugin({
    name: 'test.replace',
    view: (scope) => scope.editor.update({ plugins: [grammar] }),
  })
  editor = new Editor(host, { defaultText: 'test', plugins: [replace] })
  expect(editor.inspect().plugins).toEqual(['test.typescript'])
  expect(editor.getState().languageId).toBe('typescript')
  editor.update({ plugins: [] })
  expect(editor.getState().languageId).toBeNull()
})

it('shares a read-only dependency with direct and indirect owners until the final release', () => {
  const events: string[] = []
  const lock = definePlugin({
    name: 'test.lock',
    requiresReadOnly: true,
    setup(scope) {
      events.push('lock')
      expect(scope.insertText('unexpected')).toBe(false)
      return () => events.push('unlock')
    },
  })
  const preview = createPlugin({
    name: 'test.preview',
    uses: [lock()],
    view: () => events.push('preview'),
  })
  const reader = createPlugin({ name: 'test.reader', uses: [preview] })
  editor = new Editor(host, { defaultText: 'draft', plugins: [reader] })
  expect(editor.inspect('readOnly').holds).toBe(1)
  expect(editor.insertText('!')).toBe(false)
  const owner = editor.add(lock())
  editor.update({ plugins: [lock(), reader, preview] })
  expect(events).toEqual(['lock', 'preview'])
  expect(editor.inspect().plugins.filter((name) => name === 'test.lock')).toHaveLength(1)
  editor.update({ plugins: [] })
  expect(editor.inspect('readOnly').holds).toBe(1)
  expect(editor.getText()).toBe('draft')
  owner.dispose()
  expect(events).toEqual(['lock', 'preview', 'unlock'])
  expect(editor.insertText('!')).toBe(true)
})

it.each(['remove', 'dispose'])(
  'cleans up consumers before their factory dependencies on %s',
  (how) => {
    const events: string[] = []
    const provider = definePlugin({
      name: 'test.service',
      setup() {
        return () => events.push('provider')
      },
    })
    const consumer = createPlugin({
      name: 'test.user',
      uses: [provider()],
      view: (scope) => scope.onDispose(() => events.push('consumer')),
    })
    editor = new Editor(host, { plugins: [consumer] })
    if (how === 'dispose') editor.dispose()
    else editor.update({ plugins: [] })
    expect(events).toEqual(['consumer', 'provider'])
  },
)

it.each(['remove', 'dispose'])(
  'keeps a restarted provider alive during consumer cleanup on %s',
  (how) => {
    const token = createEditorCapabilityToken<string>('test.restarted')
    const cleanup: (string | null)[] = []
    const service = definePlugin<{ label?: string }>({
      name: token.id,
      restartOn: ['label'],
      setup(scope, options) {
        scope.provideCapability(token, options.get('label') ?? 'initial')
        return () => cleanup.push('provider')
      },
    })
    const consumer = createPlugin({
      name: 'test.reader',
      uses: [service()],
      view: (scope) => scope.onDispose(() => cleanup.push(scope.view.get(token))),
    })
    editor = new Editor(host, { plugins: [consumer] })
    editor.update({ plugins: [consumer, service({ label: 'updated' })] })
    expect(editor.get(token)).toBe('updated')
    cleanup.length = 0
    if (how === 'dispose') editor.dispose()
    else editor.update({ plugins: [] })
    expect(cleanup).toEqual(['updated', 'provider'])
  },
)

it('drains queued disposals and patches after a host callback throws', () => {
  const events: string[] = []
  const firstError = new Error('first host failure')
  let onChange = () => {}
  const owner = definePlugin({
    name: 'test.cleanup',
    setup(scope) {
      scope.onDispose(() => events.push('removed'))
    },
  })
  const next = definePlugin({
    name: 'test.next',
    setup() {
      events.push('added')
    },
  })
  const current = new Editor(host, { defaultText: 'draft', onStateChange: () => onChange() })
  editor = current
  const handle = current.add(owner())
  onChange = () => {
    onChange = () => {
      throw new Error('later failure')
    }
    handle.dispose()
    current.update({ readOnly: false })
    current.add(next())
    throw firstError
  }
  expect(() => current.update({ readOnly: true })).toThrow(firstError)
  handle.dispose()
  expect(events).toEqual(['removed', 'added'])
  expect(current.inspect('readOnly').effective).toBe(false)
  expect(current.inspect().plugins).toEqual(['test.next'])
})

it('releases a disposed plugin’s read-only hold when its requesting callback throws', () => {
  const lock = definePlugin({ name: 'test.lock', requiresReadOnly: true, setup() {} })
  let release = () => {}
  const current = new Editor(host, { defaultText: 'draft', onStateChange: () => release() })
  editor = current
  const owner = current.add(lock())
  expect(current.inspect('readOnly').holds).toBe(1)
  release = () => {
    release = () => {}
    owner.dispose()
    throw new Error('host failure')
  }
  expect(() => current.update({ languageId: 'plaintext' })).toThrow('host failure')
  expect(current.inspect('readOnly').holds).toBe(0)
  expect(current.insertText('!')).toBe(true)
})

it('does not revive a read-only plugin when add throws before returning its handle', () => {
  const lock = definePlugin({ name: 'test.orphan', requiresReadOnly: true, setup() {} })
  let notifications = 0
  const current = new Editor(host, {
    defaultText: 'draft',
    onStateChange() {
      notifications++
      if (notifications === 1) throw new Error('cannot update host')
      if (notifications === 2) throw new Error('failed during rollback')
    },
  })
  editor = current
  expect(() => current.add(lock())).toThrow('cannot update host')
  const unrelated = current.add([])
  expect(current.inspect().plugins).not.toContain('test.orphan')
  expect(current.inspect('readOnly').holds).toBe(0)
  unrelated.dispose()
})

it('applies each group replacement at its original position among queued patches', () => {
  const writes: boolean[] = []
  const writer = definePlugin({
    name: 'test.writer',
    setup(scope) {
      writes.push(scope.insertText('unexpected'))
    },
  })
  editor = new Editor(host, { defaultText: 'draft' })
  const current = editor
  const group = current.add([])
  const first = definePlugin({ name: 'test.first', setup() {} })
  const trigger = definePlugin({
    name: 'test.trigger',
    setup() {
      group.replace(first())
      current.update({ readOnly: true })
      group.replace(writer())
    },
  })
  current.update({ plugins: [trigger()] })
  expect(writes).toEqual([false])
  expect(current.getText()).toBe('draft')
})

it('protects a queued group immediately, through installation and until its queued release', () => {
  const writes: boolean[] = []
  const lock = definePlugin({ name: 'test.lock', requiresReadOnly: true, setup() {} })
  const writer = definePlugin({
    name: 'test.writer',
    setup(scope) {
      writes.push(scope.insertText('unexpected'))
    },
  })
  editor = new Editor(host, { defaultText: 'draft' })
  const current = editor
  const trigger = definePlugin({
    name: 'test.trigger',
    setup(scope) {
      const group = current.add(lock())
      writes.push(scope.insertText('unexpected'))
      current.update({ plugins: [writer()] })
      group.dispose()
    },
  })
  current.update({ plugins: [trigger()] })
  expect(writes).toEqual([false, false])
  expect(current.getText()).toBe('draft')
  expect(current.inspect('readOnly').holds).toBe(0)
  expect(current.insertText('!')).toBe(true)
})

it.each(['remove', 'restart'])(
  'releases an outgoing capability before a retained watcher on %s',
  (how) => {
    const token = createEditorCapabilityToken<string>('test.owner')
    const first = definePlugin<{ enabled: boolean }>({
      name: 'test.first',
      restartOn: ['enabled'],
      setup(scope, options) {
        if (options.get('enabled')) scope.provideCapability(token, 'first')
      },
    })
    let installs = 0
    const next = definePlugin<{ enabled: boolean }>({
      name: 'test.next',
      setup(scope, options) {
        installs++
        options.watch('enabled', (enabled) => enabled && scope.provideCapability(token, 'next'))
      },
    })
    editor = new Editor(host, { plugins: [first({ enabled: true }), next({ enabled: false })] })
    expect(editor.get(token)).toBe('first')
    editor.update({
      plugins: [next({ enabled: true }), how === 'restart' && first({ enabled: false })],
    })
    expect(editor.get(token)).toBe('next')
    expect(editor.inspect().diagnostics).toEqual([])
    expect(installs).toBe(1)
  },
)

it('keeps successful siblings active when a factory fails and retries a changed request', () => {
  let attempts = 0
  let installs = 0
  const icon = createPluginFactory<{ shape: string }>({
    name: 'test.icon',
    create({ shape }) {
      attempts++
      if (shape === 'unsupported') throw new Error('unsupported shape')
      return { name: 'test.icon', activate() {} }
    },
  })
  const sibling = definePlugin({
    name: 'test.sibling',
    setup() {
      installs++
    },
  })
  const request = (shape: string) => [icon({ shape }), sibling()]
  editor = new Editor(host, { plugins: request('unsupported'), defaultText: 'text' })
  expect(editor.inspect().diagnostics).toMatchObject([
    { code: 'PLUGIN_FAILED', plugin: 'test.icon', phase: 'create' },
  ])
  expect(editor.inspect().plugins).toContain('test.sibling')
  editor.update({ plugins: request('unsupported'), wordWrap: true })
  expect(attempts).toBe(1)
  expect(editor.isWordWrapEnabled()).toBe(true)
  editor.update({ plugins: request('circle') })
  expect(attempts).toBe(2)
  expect(installs).toBe(1)
  expect(editor.inspect().plugins).toContain('test.icon')
  expect(editor.inspect().diagnostics).toEqual([])
  expect(editor.getText()).toBe('text')
})

it('reconciles a shared plugin independently per editor and preserves the owned document', () => {
  const events: string[] = []
  let activeSubscriptions = 0
  const presentation = definePlugin<{ mode: MarkdownMode; preview: boolean }>({
    name: 'presentation',
    restartOn: ['preview'],
    setup(scope, options) {
      activeSubscriptions++
      const opened = options.get('mode')
      events.push('activate ' + opened)
      options.watch('mode', (mode) => events.push('show ' + mode))
      scope.onDispose(() => {
        activeSubscriptions--
        events.push('release ' + opened)
      })
    },
  })
  const recipe = (mode: MarkdownMode) => ({
    languageId: 'markdown' as const,
    wordWrap: true,
    plugins: [presentation({ mode, preview: mode === 'preview' })],
  })
  const initial = recipe('source')
  expect(events).toEqual([])
  editor = new Editor(host, initial)
  const otherHost = document.createElement('div')
  host.after(otherHost)
  const other = new Editor(otherHost, initial)
  try {
    other.setText('other content')
    expect(activeSubscriptions).toBe(2)
    const text = Array.from({ length: 160 }, (_, row) => `row ${row}`).join('\n')
    editor.setText(text)
    editor.edit({ from: 0, to: 0, text: '!' })
    editor.setSelection(200, 204, { reveal: false })
    editor.setScrollPosition({ top: 300 })
    const bufferSession = editor.getBufferSession()
    const selection = editor.getSelections()
    const scroll = editor.getScrollPosition()
    expect(scroll.top).toBeGreaterThan(0)
    expect(editor.getState().languageId).toBe('markdown')
    expect(editor.isWordWrapEnabled()).toBe(true)

    events.length = 0
    editor.update(recipe('source'))
    expect(events).toEqual([])
    editor.update(recipe('reveal'))
    editor.update(recipe('visual'))
    expect(events).toEqual(['show reveal', 'show visual'])
    events.length = 0
    editor.update(recipe('preview'))
    expect(events).toEqual(['release source', 'activate preview', 'show preview'])
    editor.update({ plugins: [], wordWrap: undefined })
    expect(activeSubscriptions).toBe(1)
    expect(editor.isWordWrapEnabled()).toBe(false)
    expect(other.getState().languageId).toBe('markdown')

    editor.syncText(`!${text}`, { documentMode: 'static', languageId: 'typescript' })
    expect(editor.getBufferSession()).toBe(bufferSession)
    expect(editor.getSelections()).toEqual(selection)
    expect(editor.getScrollPosition()).toEqual(scroll)
    expect(editor.getState()).toMatchObject({ documentMode: 'static', languageId: 'typescript' })
    expect(editor.dispatchCommand('undo')).toBe(false)
    expect(bufferSession?.applyText('blocked').kind).toBe('none')
    expect(editor.materializeFullText()).toBe(`!${text}`)
    editor.configureDocument({ documentMode: 'session' })
    expect(editor.getBufferSession()).toBe(bufferSession)
    expect(editor.getState().canUndo).toBe(true)
    expect(editor.dispatchCommand('undo')).toBe(true)
    expect(editor.materializeFullText()).toBe(text)
  } finally {
    other.dispose()
    otherHost.remove()
  }
  expect(activeSubscriptions).toBe(0)
})

it('applies the latest configuration requested during activation and teardown', () => {
  const mounted = new Editor(host)
  editor = mounted
  const events: string[] = []
  const plugin: EditorPlugin = {
    name: 'reentrant',
    activate() {
      events.push('activate')
      mounted.update({ languageId: 'typescript', wordWrap: false, plugins: [] })
      return { dispose: () => events.push('release') }
    },
    dispose() {
      events.push('dispose')
      mounted.update({ languageId: 'markdown', wordWrap: true, plugins: [] })
    },
  }
  mounted.setText('test')
  mounted.update({ languageId: 'javascript', wordWrap: true, plugins: [plugin] })

  expect(events).toEqual(['activate', 'release', 'dispose'])
  expect(mounted.getState().languageId).toBe('markdown')
  expect(mounted.isWordWrapEnabled()).toBe(true)
})

it('preserves independent settings from consecutive patches queued during setup', () => {
  const replace = createPlugin({
    name: 'test.queue',
    view: ({ editor }) => {
      editor.update({ plugins: [], readOnly: true, fontSize: 16 })
      editor.update({ plugins: [], wordWrap: true })
      editor.update({ fontSize: 18 })
    },
  })
  editor = new Editor(host, { plugins: [replace] })
  expect(editor.inspect().plugins).toEqual([])
  expect(editor.inspect('readOnly').effective).toBe(true)
  expect(editor.isWordWrapEnabled()).toBe(true)
  expect(editor.inspect('fontSize').requested).toBe(18)
})

it('releases a plugin that removes itself from its initial view', () => {
  const events: string[] = []
  const plugin = createPlugin({
    name: 'initial-view',
    view(scope) {
      events.push('mount')
      scope.onDispose(() => events.push('release'))
      scope.editor.update({ languageId: 'markdown', plugins: [] })
    },
  })
  editor = new Editor(host, { plugins: [plugin], defaultText: 'initial' })
  expect(events).toEqual(['mount', 'release'])
  expect(editor.getState().languageId).toBe('markdown')
})

it('uses the editor mode default for new text after a per-document override', () => {
  editor = new Editor(host, { documentMode: 'static' })
  editor.setText('editable', { documentMode: 'session' })
  expect(editor.insertText('!')).toBe(true)
  editor.setText('preview')
  expect(editor.getState().documentMode).toBe('static')
  expect(editor.insertText('!')).toBe(false)
  editor.update({ documentMode: 'session' })
  editor.setText('new')
  expect(editor.getState().documentMode).toBe('session')
  expect(editor.insertText('!')).toBe(true)
})

it('opens the first edit with the current language default', () => {
  editor = new Editor(host, { languageId: 'typescript' })
  editor.update({ languageId: 'markdown' })
  editor.edit({ from: 0, to: 0, text: '# Note' })

  expect(editor.materializeFullText()).toBe('# Note')
  expect(editor.getState().languageId).toBe('markdown')
  expect(editor.getState().documentId).toBeNull()
})

it('keeps a read-only hold through clear and releases it into pristine input', async () => {
  editor = new Editor(host)
  const hold = editor.add(
    createPlugin({ name: 'test.hold', view: (scope) => scope.requireReadOnly() }),
  )
  editor.clear()
  editor.focus()
  await commands.proofType('x')
  expect(editor.getPresentationState()).toBe('empty')
  expect(editor.materializeFullText()).toBe('')
  hold.dispose()
  await commands.proofType('y')
  expect(editor.materializeFullText()).toBe('y')
})

it('applies an equal resubmission after a programmatic text replacement', () => {
  const documentSync = createEditorDocumentOptionSync()
  editor = new Editor(host)
  documentSync.sync(editor, { text: 'parent' })
  editor.setText('imperative')
  const session = editor.getBufferSession()

  documentSync.sync(editor, { text: 'parent', languageId: 'markdown' })
  expect(editor.materializeFullText()).toBe('parent')
  expect(editor.getBufferSession()).toBe(session)
  expect(editor.getState().languageId).toBe('markdown')
})

it('publishes URI changes without replacing the document or its sync point', () => {
  const views: EditorViewSnapshot[] = []
  const documentSync = createEditorDocumentOptionSync()
  editor = new Editor(host, {
    plugins: [
      {
        activate: (context) =>
          context.registerViewContribution({
            createContribution: () => ({
              update: (snapshot) => views.push(snapshot),
              dispose() {},
            }),
          }),
      },
    ],
  })
  documentSync.sync(editor, { text: 'alpha', documentUri: 'file:///before.ts' })
  const session = editor.getBufferSession()
  const before = views.at(-1)
  expect(before?.documentUri).toBe('file:///before.ts')

  documentSync.sync(editor, { text: 'alpha', documentUri: 'file:///after.ts' })
  const after = views.at(-1)
  expect(after?.documentUri).toBe('file:///after.ts')
  expect(after?.documentSyncPoint).toEqual(before?.documentSyncPoint)
  expect(after?.textVersion).toBe(before?.textVersion)
  expect(editor.getBufferSession()).toBe(session)

  editor.syncText('beta')
  expect(views.at(-1)?.documentUri).toBe('file:///after.ts')
  documentSync.sync(editor, { text: 'beta' })
  expect(views.at(-1)?.documentUri).toBeUndefined()
})

it('places a composition on the primary row and commits at both carets', async () => {
  editor = new Editor(host, { defaultText: 'ab\ncd' })
  editor.focus()
  editor.setSelections([{ anchor: 4 }, { anchor: 1 }])
  await commands.proofImeComposition('語')
  const candidate = host.querySelector<HTMLElement>('.editor-virtualized-composition')!
  const row = host.querySelectorAll('.editor-virtualized-row')[1]!
  expect(candidate.getBoundingClientRect().top).toBeCloseTo(row.getBoundingClientRect().top, 0)
  await commands.proofInsertText('語')
  expect(editor.getText()).toBe('a語b\nc語d')
  expect(editor.getSelections().map(({ headOffset }) => headOffset)).toEqual([6, 2])
})

it('ignores a late read-only request from a removed plugin during composition', async () => {
  let lateHold = () => {}
  const old = definePlugin({
    name: 'test.retired',
    setup(scope) {
      lateHold = () => scope.requireReadOnly()
    },
  })
  editor = new Editor(host, { defaultText: 'draft', plugins: [old()] })
  editor.update({ plugins: [] })
  editor.focus()
  editor.setSelection(5)
  await commands.proofImeComposition('語')
  lateHold()
  await commands.proofInsertText('語')
  await expect.poll(() => editor?.getText()).toBe('draft語')
  expect(editor.inspect('readOnly').holds).toBe(0)
})

it.each([
  { latest: 'two', expected: 'two' },
  { latest: 'one', expected: 'one shared' },
  { latest: 'third', expected: 'third' },
])(
  'applies only the final parent request "$latest" after a peer edits during composition',
  async ({ latest, expected }) => {
    const binding = createEditorDocumentOptionSync()
    const proposals: string[] = []
    const text = binding.bindTextChanges(
      () => editor ?? null,
      () => (value) => proposals.push(value),
      () => {},
    )
    editor = new Editor(host, {
      inputRoute: 'textarea',
      get onTextChange() {
        return text.listener
      },
      onStateChange: (_state, change) => text.observeChange(change),
    })
    binding.sync(editor, { text: 'one' })
    editor.setSelection(1)
    editor.focus()
    await commands.proofImeComposition('語')
    binding.sync(editor, { text: 'two' })
    createEditorBufferSession(editor.getBufferSession()!.buffer).applyText(' shared')
    binding.sync(editor, { text: latest })
    expect(editor.getText()).toBe('one shared')
    await commands.proofImeComposition('')
    await expect.poll(() => editor?.getText()).toBe(expected)
    expect(proposals).toEqual([])
  },
)

it('publishes the real IME commit before applying the latest external text', async () => {
  const documentSync = createEditorDocumentOptionSync()
  const commits: string[] = []
  editor = new Editor(host, {
    onChange: (_state, change) => {
      if (change?.edits.length && !documentSync.applyingDocumentText()) {
        commits.push(change.textSnapshot.length === 6 ? 'ime' : 'unexpected')
      }
    },
  })
  documentSync.sync(editor, { text: 'alpha' })
  editor.setSelection(5)
  editor.focus()
  await commands.proofImeComposition('語')

  documentSync.sync(editor, { text: 'superseded' })
  documentSync.sync(editor, { text: 'parent', languageId: 'typescript' })
  expect(editor.materializeFullText()).toBe('alpha')
  expect(commits).toEqual([])

  await commands.proofInsertText('語')
  await expect.poll(() => editor?.materializeFullText()).toBe('parent')
  expect(commits).toEqual(['ime'])
  expect(editor.getState().languageId).toBe('typescript')
})
