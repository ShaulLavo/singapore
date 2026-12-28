import { expect, test } from 'vitest'
import { commands } from 'vitest/browser'
import type { Envelope } from '@singapore-editor/collab'
import { CollaborationSession } from '@singapore-editor/collaboration'
import { createCollaborationPlugin } from '@singapore-editor/collaboration/editor'
import { InMemoryTransport } from '@singapore-editor/collaboration/transports'
import { createEditorBufferSession } from '@singapore-editor/core'
import { createEditorDocumentOptionSync, Editor } from '@singapore-editor/dom'

test.each([true, false])(
  'delayed replies cannot revert a peer (echo before next edit: %s)',
  async (early) => {
    const transport = new InMemoryTransport<Envelope>()
    const connect = (peer: string) =>
      new CollaborationSession({
        peer,
        room: 'controlled',
        document: 'draft',
        epoch: '1',
        text: 'one',
        transport: (router) => transport.connect(router),
      })
    const host = connect('local')
    const remote = connect('remote')
    const container = document.body.appendChild(document.createElement('section'))
    const sync = createEditorDocumentOptionSync()
    const localChanges: string[] = []
    const text = sync.bindTextChanges(
      () => local,
      () => (next) => localChanges.push(next),
      () => {},
    )
    const local: Editor = new Editor(container.appendChild(document.createElement('div')), {
      get onTextChange() {
        return text.listener
      },
      onStateChange: (_state, change) => text.observeChange(change),
    })
    const other = new Editor(container.appendChild(document.createElement('div')), {
      defaultText: 'one',
    })
    try {
      const render = (value = 'one') => sync.sync(local, { documentId: 'draft', text: value })
      render()
      local.add(createCollaborationPlugin({ host }))
      other.add(createCollaborationPlugin({ host: remote }))
      other.insertText(' shared')
      await expect.poll(() => local.getText()).toBe('one shared')
      render()
      expect(local.getText()).toBe('one shared')
      expect(localChanges).toEqual([])
      local.setSelection(local.getTextSnapshot().length)
      local.insertText('!')
      render()
      expect(local.getText()).toBe('one shared!')
      await expect.poll(() => other.getText()).toBe('one shared!')
      expect(localChanges).toEqual(['one shared!'])
      other.setSelection(other.getTextSnapshot().length)
      other.insertText(' again')
      await expect.poll(() => local.getText()).toBe('one shared! again')
      if (early) render('one shared!')
      local.setSelection(11)
      local.insertText('?')
      render('one shared!')
      expect(local.getText()).toBe('one shared!? again')
      await expect.poll(() => other.getText()).toBe('one shared!? again')
      local.insertText('#')
      render('one shared!? again')
      expect(local.getText()).toBe('one shared!?# again')
      render('one shared!?# again')
      await expect.poll(() => other.getText()).toBe('one shared!?# again')
      expect(localChanges).toEqual(['one shared!', 'one shared!? again', 'one shared!?# again'])
    } finally {
      local.dispose()
      other.dispose()
      container.remove()
      await Promise.all([host.dispose(), remote.dispose()])
    }
  },
)

test('one session projects to independent views and stays live after they detach', async () => {
  const transport = new InMemoryTransport<Envelope>()
  let closes = 0
  const newPeer = (peer: string) =>
    new CollaborationSession({
      peer,
      room: 'views',
      document: 'views',
      epoch: '1',
      text: 'seed',
      transport(router) {
        const connection = transport.connect(router)
        return {
          close() {
            closes++
            connection.close()
          },
        }
      },
    })
  const host = newPeer('a')
  const remote = newPeer('b')
  const localPlugin = createCollaborationPlugin({
    host,
    presence: { displayName: 'Local', colour: '#3775c5' },
  })
  const remotePlugin = createCollaborationPlugin({
    host: remote,
    presence: { displayName: 'Remote', colour: '#c57537' },
  })
  const editors: Editor[] = []
  const container = document.createElement('section')
  document.body.append(container)
  const mount = (plugin: typeof localPlugin) => {
    const element = document.createElement('div')
    element.style.cssText = 'width: 500px; height: 120px'
    container.append(element)
    const editor = new Editor(element)
    editors.push(editor)
    editor.setText('seed')
    const participation = editor.add(plugin)
    return { editor, element, participation }
  }

  try {
    const first = mount(localPlugin)
    const second = mount(localPlugin)
    const other = mount(remotePlugin)
    expect(first.editor.getBufferSession()?.buffer).not.toBe(
      second.editor.getBufferSession()?.buffer,
    )
    other.editor.focus()
    await expect
      .poll(() => {
        const caret = first.element.querySelector('.editor-remote-caret')
        if (!caret) return null
        const style = getComputedStyle(caret)
        return [style.position, style.width]
      })
      .toEqual(['absolute', '2px'])

    first.editor.edit({ from: 4, to: 4, text: ' one' })
    expect(second.editor.materializeFullText()).toBe('seed one')
    second.editor.edit({ from: 8, to: 8, text: ' two' })
    expect(first.editor.materializeFullText()).toBe('seed one two')
    first.editor.dispatchCommand('undo')
    expect(second.editor.materializeFullText()).toBe('seed two')
    await expect.poll(() => other.editor.materializeFullText()).toBe('seed two')

    first.participation.dispose()
    second.participation.dispose()
    expect(closes).toBe(0)
    other.editor.edit({ from: 8, to: 8, text: ' remote' })
    await expect.poll(() => host.document.confirmedSnapshot().buffer.length).toBe(15)
    expect(host.document.engine.text()).toBe('seed two remote')
    expect(first.editor.materializeFullText()).toBe('seed two')
    expect(second.editor.materializeFullText()).toBe('seed two')
    expect(host.session.status).toBe('stable')

    second.editor.add(localPlugin)
    expect(second.editor.materializeFullText()).toBe('seed two remote')
    second.editor.edit({ from: 15, to: 15, text: ' reattached' })
    await expect.poll(() => other.editor.materializeFullText()).toBe('seed two remote reattached')
    await expect.poll(() => host.session.pending.size).toBe(0)
    await host.dispose()
    second.editor.edit({ from: 0, to: 0, text: 'native ' })
    expect(second.editor.materializeFullText()).toBe('native seed two remote reattached')
    expect(host.document.engine.text()).toBe('seed two remote reattached')
  } finally {
    for (const editor of editors) editor.dispose()
    container.remove()
    await Promise.all([host.dispose(), remote.dispose(), host.dispose()])
  }
  expect(closes).toBe(2)
})

test.for(['first', 'second'] as const)(
  'shared buffer stays collaborative after the %s view closes',
  async (closeFirst) => {
    const transport = new InMemoryTransport<Envelope>()
    const newPeer = (peer: string) =>
      new CollaborationSession({
        peer,
        room: 'shared-buffer',
        document: 'shared-buffer',
        epoch: '1',
        text: 'seed',
        transport: (router) => transport.connect(router),
      })
    const host = newPeer('a')
    const remote = newPeer('b')
    const editors: Editor[] = []
    const container = document.createElement('section')
    document.body.append(container)
    const mount = (plugin?: ReturnType<typeof createCollaborationPlugin>) => {
      const element = document.createElement('div')
      element.style.cssText = 'width: 500px; height: 90px'
      container.append(element)
      const editor = new Editor(element, { plugins: plugin ? [plugin] : [] })
      editors.push(editor)
      return editor
    }
    const released = new Set<string>()
    const viewPlugin = (name: string) =>
      createCollaborationPlugin({
        host,
        presence: { displayName: name, colour: '#3775c5' },
        onReady: () => () => void released.add(name),
      })

    try {
      const first = mount()
      const second = mount()
      const independent = mount(createCollaborationPlugin({ host }))
      const other = mount()
      const firstPlugin = viewPlugin('first')
      const secondPlugin = viewPlugin('second')
      first.setText('seed')
      const buffer = first.getBufferSession()!.buffer
      second.attachSession(createEditorBufferSession(buffer))
      const firstParticipation = first.add(firstPlugin)
      const secondParticipation = second.add(secondPlugin)
      other.add(
        createCollaborationPlugin({
          host: remote,
          presence: { displayName: 'remote', colour: '#c57537' },
        }),
      )

      const closing = closeFirst === 'first' ? first : second
      const survivor = closeFirst === 'first' ? second : first
      const survivorName = closeFirst === 'first' ? 'second' : 'first'
      const participation = closeFirst === 'first' ? secondParticipation : firstParticipation
      closing.focus()
      closing.setSelection(4)
      await commands.editorType('!')
      await expect.poll(() => other.materializeFullText()).toBe('seed!')
      expect(independent.materializeFullText()).toBe('seed!')
      await expect.poll(() => remote.presence.states[0]?.displayName).toBe(closeFirst)

      closing.dispose()
      survivor.focus()
      survivor.setSelection(5)
      await commands.editorType('?')
      expect(survivor.materializeFullText()).toBe('seed!?')
      expect(host.document.engine.text()).toBe('seed!?')
      expect(independent.materializeFullText()).toBe('seed!?')
      expect(released).toEqual(new Set([closeFirst]))
      await expect.poll(() => other.materializeFullText()).toBe('seed!?')
      await expect.poll(() => remote.presence.states[0]?.displayName).toBe(survivorName)

      survivor.dispatchCommand('undo')
      await expect.poll(() => other.materializeFullText()).toBe('seed!')
      survivor.dispatchCommand('undo')
      await expect.poll(() => other.materializeFullText()).toBe('seed')
      survivor.dispatchCommand('redo')
      survivor.dispatchCommand('redo')
      await expect.poll(() => other.materializeFullText()).toBe('seed!?')

      other.edit({ from: 0, to: 0, text: 'remote ' })
      await expect.poll(() => survivor.materializeFullText()).toBe('remote seed!?')
      participation.dispose()
      expect(released).toEqual(new Set(['first', 'second']))
      expect(buffer.getSnapshot().charIds).toBeNull()
      await expect.poll(() => remote.presence.states).toEqual([])
      survivor.edit({ from: 0, to: 0, text: 'native ' })
      independent.edit({ from: 13, to: 13, text: ' live' })
      await expect.poll(() => other.materializeFullText()).toBe('remote seed!? live')
      expect(survivor.materializeFullText()).toBe('native remote seed!?')
    } finally {
      for (const editor of editors) editor.dispose()
      container.remove()
      await Promise.all([host.dispose(), remote.dispose()])
    }
  },
)
