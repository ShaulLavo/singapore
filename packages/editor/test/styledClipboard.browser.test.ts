import { expect, it } from 'vitest'
import { commands } from 'vitest/browser'
import { detectPlatform } from '@shaulavo/hotkeys'
import { Editor } from '../src/editor/Editor'
import { createDocumentSession } from '@singapore-editor/core'
import '../src/style.css'

const nativeModifier = detectPlatform() === 'mac' ? 'Meta' : 'Control'

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofClipboardPermissions(): Promise<void>
  }
}

it('copies ordered styled fragments with trusted keys into rich and plain receivers', async () => {
  await commands.proofClipboardPermissions()
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:600px;height:140px'
  const rich = document.createElement('div')
  rich.contentEditable = 'true'
  rich.style.cssText = 'height:60px;background:white;color:black'
  const plain = document.createElement('textarea')
  document.body.append(host, rich, plain)
  const session = createDocumentSession('const x = 1\nother & text')
  const editor = new Editor(host)
  editor.attachSession(session)
  session.setSelections([
    { anchor: 0, head: 5 },
    { anchor: 12, head: 24 },
  ])
  editor.setTokens([{ start: 0, end: 5, style: { color: '#123456' } }])
  try {
    editor.focus()
    await commands.proofKeyPress(`${nativeModifier}+c`)
    rich.focus()
    await commands.proofKeyPress(`${nativeModifier}+v`)
    expect(rich.textContent).toBe('const\nother & text')
    const styled = [...rich.querySelectorAll('span')].find((node) => node.textContent === 'const')
    expect(styled).toBeDefined()
    expect(getComputedStyle(styled!).color).toBe('rgb(18, 52, 86)')
    plain.focus()
    await commands.proofKeyPress(`${nativeModifier}+v`)
    expect(plain.value).toBe('const\nother & text')
  } finally {
    editor.dispose()
    host.remove()
    rich.remove()
    plain.remove()
  }
})

it('pastes identical text copied from a non-editor control at the caret', async () => {
  await commands.proofClipboardPermissions()
  const host = document.createElement('div')
  const external = document.createElement('textarea')
  host.style.cssText = 'display:flex;width:600px;height:140px'
  document.body.append(host, external)
  const editor = new Editor(host)
  try {
    editor.setText('same\ntarget')
    editor.setSelection(1)
    editor.focus()
    await commands.proofKeyPress(`${nativeModifier}+c`)
    expect(await navigator.clipboard.readText()).toBe('same\n')

    external.value = 'same\n'
    external.focus()
    external.select()
    await commands.proofKeyPress(`${nativeModifier}+c`)

    editor.setSelection(6)
    editor.focus()
    await commands.proofKeyPress(`${nativeModifier}+v`)
    expect(editor.materializeFullText()).toBe('same\ntsame\narget')
  } finally {
    editor.dispose()
    host.remove()
    external.remove()
  }
})

it('carries editor metadata through the browser Async Clipboard API', async () => {
  await commands.proofClipboardPermissions()
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:600px;height:140px'
  document.body.append(host)
  const editor = new Editor(host)
  try {
    editor.setText('source\ntarget')
    editor.setSelection(1)
    editor.focus()
    expect(editor.dispatchCommand('copy')).toBe(true)
    await expect.poll(() => navigator.clipboard.readText()).toBe('source\n')
    const [item] = await navigator.clipboard.read()
    expect(item?.types).toContain('text/html')

    editor.setSelection(8)
    expect(editor.dispatchCommand('paste')).toBe(true)
    await expect.poll(() => editor.materializeFullText()).toBe('source\nsource\ntarget')
  } finally {
    editor.dispose()
    host.remove()
  }
})

it('preserves a leading BOM and whole-line metadata from Async Clipboard to native paste', async () => {
  await commands.proofClipboardPermissions()
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:600px;height:140px'
  document.body.append(host)
  const editor = new Editor(host)
  try {
    editor.setText('prefix\n\uFEFFsource\ntarget')
    editor.setSelection(8)
    editor.focus()
    await navigator.clipboard.writeText('')
    await copyByRoute(editor, 'command', '\uFEFFsource\n')
    editor.setSelection(16)
    await pasteByOtherRoute(editor, 'command')
    expect(editor.materializeFullText()).toBe('prefix\n\uFEFFsource\n\uFEFFsource\ntarget')
  } finally {
    editor.dispose()
    host.remove()
  }
})

it.each(['keys', 'command'] as const)(
  'preserves line and selection distribution when copying with %s and pasting by the other route',
  async (copyRoute) => {
    await commands.proofClipboardPermissions()
    const host = document.createElement('div')
    host.style.cssText = 'display:flex;width:600px;height:140px'
    document.body.append(host)
    const session = createDocumentSession('alpha\nbeta\ntarget\nother')
    const editor = new Editor(host)
    editor.attachSession(session)
    try {
      editor.focus()
      await navigator.clipboard.writeText('')
      session.setSelections([
        { anchor: 1, head: 1 },
        { anchor: 7, head: 7 },
      ])
      await copyByRoute(editor, copyRoute, 'alpha\nbeta\n')
      session.setSelections([
        { anchor: 12, head: 12 },
        { anchor: 19, head: 19 },
      ])
      await pasteByOtherRoute(editor, copyRoute)
      await expect
        .poll(() => editor.materializeFullText())
        .toBe('alpha\nbeta\nalpha\ntarget\nbeta\nother')

      session.setSelections([
        { anchor: 0, head: 2 },
        { anchor: 6, head: 8 },
      ])
      await copyByRoute(editor, copyRoute, 'al\nbe')
      session.setSelections([
        { anchor: 18, head: 18 },
        { anchor: 30, head: 30 },
      ])
      await pasteByOtherRoute(editor, copyRoute)
      await expect
        .poll(() => editor.materializeFullText())
        .toBe('alpha\nbeta\nalpha\ntalarget\nbeta\nobether')
    } finally {
      editor.dispose()
      host.remove()
    }
  },
)

async function copyByRoute(
  editor: Editor,
  route: 'keys' | 'command',
  plain: string,
): Promise<void> {
  editor.focus()
  if (route === 'keys') await commands.proofKeyPress(`${nativeModifier}+c`)
  else expect(editor.dispatchCommand('copy')).toBe(true)
  await expect.poll(() => navigator.clipboard.readText()).toBe(plain)
}

async function pasteByOtherRoute(editor: Editor, copyRoute: 'keys' | 'command'): Promise<void> {
  editor.focus()
  if (copyRoute === 'keys') expect(editor.dispatchCommand('paste')).toBe(true)
  else await commands.proofKeyPress(`${nativeModifier}+v`)
}
