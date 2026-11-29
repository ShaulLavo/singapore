import { expect, test } from 'vitest'
import type { Envelope } from '@singapore-editor/collab'
import { CollaborationSession } from '@singapore-editor/collaboration'
import { createCollaborationPlugin } from '@singapore-editor/collaboration/editor'
import { InMemoryTransport } from '@singapore-editor/collaboration/transports'
import { Editor } from '@singapore-editor/dom'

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
    editor.addPlugin(plugin)
    return { editor, element }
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

    first.editor.removePlugin(localPlugin)
    second.editor.removePlugin(localPlugin)
    expect(closes).toBe(0)
    other.editor.edit({ from: 8, to: 8, text: ' remote' })
    await expect.poll(() => host.document.confirmedSnapshot().buffer.length).toBe(15)
    expect(host.document.engine.text()).toBe('seed two remote')
    expect(first.editor.materializeFullText()).toBe('seed two')
    expect(second.editor.materializeFullText()).toBe('seed two')
    expect(host.session.status).toBe('stable')

    second.editor.addPlugin(localPlugin)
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
