import { afterEach, beforeEach, expect, it } from 'vitest'
import { commands } from 'vitest/browser'
import {
  Editor,
  createPlugin,
  defineEditorFeature,
  createEditorDocumentOptionSync,
  type EditorPlugin,
  type EditorViewSnapshot,
} from '../src'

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

it('reconciles named features independently per editor and preserves the owned document', () => {
  const events: string[] = []
  let activeSubscriptions = 0

  function plugin(label: string): EditorPlugin {
    return {
      name: 'presentation',
      activate() {
        activeSubscriptions++
        events.push(`activate ${label}`)
        return {
          dispose() {
            activeSubscriptions--
            events.push(`release ${label}`)
          },
        }
      },
      dispose: () => events.push(`dispose ${label}`),
    }
  }

  type Mode = 'source' | 'reveal' | 'preview'
  function create(options: { mode: Mode }): EditorPlugin {
    events.push(`create ${options.mode}`)
    return plugin(options.mode)
  }

  const feature = (mode: Mode) =>
    defineEditorFeature({
      name: 'presentation',
      options: { mode },
      equals: (left, right) => left.mode === right.mode,
      create,
      reconfigure: (_plugin, next, previous) => {
        if (next.mode === 'preview') return false
        events.push(`update ${previous.mode} to ${next.mode}`)
        return true
      },
    })

  const kit = (mode: Mode) => ({
    name: 'markdown',
    defaults: { languageId: 'markdown', wordWrap: true },
    features: [feature(mode)],
  })
  const initial = kit('source')
  expect(events).toEqual([])

  editor = new Editor(host, { kit: initial })
  const otherHost = document.createElement('div')
  host.after(otherHost)
  const other = new Editor(otherHost, { kit: initial })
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
    editor.reconfigure({ kit: kit('source') })
    expect(events).toEqual([])
    editor.reconfigure({ kit: kit('source'), features: [feature('reveal')] })
    expect(events).toEqual(['update source to reveal'])
    events.length = 0
    editor.reconfigure({ kit: kit('source'), features: [feature('preview')] })
    expect(events).toEqual([
      'release source',
      'dispose source',
      'create preview',
      'activate preview',
    ])
    events.length = 0

    const explicit = plugin('explicit')
    editor.setPlugins([explicit])
    expect(events).toEqual(['release preview', 'dispose preview', 'activate explicit'])
    events.length = 0
    editor.reconfigure({ kit: kit('source'), plugins: [explicit], features: [feature('reveal')] })
    expect(events).toEqual([])
    editor.setPlugins([])
    expect(events).toEqual([
      'release explicit',
      'dispose explicit',
      'create reveal',
      'activate reveal',
    ])
    editor.reconfigure({})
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
  const feature = defineEditorFeature({
    name: 'reentrant',
    options: {},
    create: () => ({
      name: 'reentrant',
      activate() {
        events.push('activate')
        mounted.reconfigure({ languageId: 'typescript', wordWrap: false })
        return { dispose: () => events.push('release') }
      },
      dispose() {
        events.push('dispose')
        mounted.reconfigure({ languageId: 'markdown', wordWrap: true })
      },
    }),
  })
  mounted.setText('test')
  mounted.reconfigure({ languageId: 'javascript', wordWrap: true, features: [feature] })

  expect(events).toEqual(['activate', 'release', 'dispose'])
  expect(mounted.getState().languageId).toBe('markdown')
  expect(mounted.isWordWrapEnabled()).toBe(true)
})

it('releases a feature that removes itself from its initial view', () => {
  const events: string[] = []
  const feature = defineEditorFeature({
    name: 'initial-view',
    options: {},
    create: () =>
      createPlugin({
        name: 'initial-view',
        view(scope) {
          events.push('mount')
          scope.onDispose(() => events.push('release'))
          scope.editor.reconfigure({ languageId: 'markdown' })
        },
      }),
  })
  editor = new Editor(host, { features: [feature], defaultText: 'initial' })
  expect(events).toEqual(['mount', 'release'])
  expect(editor.getState().languageId).toBe('markdown')
})

it('opens the first edit with the current kit language default', () => {
  editor = new Editor(host, {
    kit: { name: 'code', defaults: { languageId: 'typescript' }, features: [] },
  })
  editor.reconfigure({
    kit: { name: 'markdown', defaults: { languageId: 'markdown' }, features: [] },
  })
  editor.edit({ from: 0, to: 0, text: '# Note' })

  expect(editor.materializeFullText()).toBe('# Note')
  expect(editor.getState().languageId).toBe('markdown')
  expect(editor.getState().documentId).toBeNull()
})

it('keeps a read-only hold through clear and releases it into pristine input', async () => {
  editor = new Editor(host)
  const hold = editor.addPlugin(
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
