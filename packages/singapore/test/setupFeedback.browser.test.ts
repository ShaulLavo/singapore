import { Editor, lineNumbers, type EditorDiagnostic } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let host: HTMLDivElement
let editor: Editor
let reports: EditorDiagnostic[]

beforeEach(() => {
  reports = []
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:320px;height:180px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  host.remove()
  vi.restoreAllMocks()
})

function onDiagnostic(issue: EditorDiagnostic) {
  reports.push(issue)
}

function active() {
  return editor.inspect().diagnostics.map((issue) => issue.code)
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

test('a missing language is actionable and recovers when its grammar is installed', async () => {
  const warn = vi.spyOn(console, 'warn')
  editor = new Editor(host, { defaultText: 'private', languageId: 'typescript', onDiagnostic })
  await expect.poll(() => reports).toHaveLength(1)
  expect(reports[0]).toMatchObject({
    code: 'MISSING_LANGUAGE_PROVIDER',
    languageId: 'typescript',
    fix: expect.stringMatching(/plugin/),
  })
  expect(warn).not.toHaveBeenCalled()
  expect(JSON.stringify(reports)).not.toContain('private')
  expect(active()).toEqual(['MISSING_LANGUAGE_PROVIDER'])
  editor.insertText('!')
  editor.setText('const n = 42')
  editor.update({ plugins: [lineNumbers()] })
  await nextFrame()
  expect(reports).toHaveLength(1)
  const grammar = editor.add(typescript())
  await expect.poll(active).toEqual([])
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  expect(reports).toHaveLength(1)
  grammar.dispose()
  await expect.poll(active).toEqual(['MISSING_LANGUAGE_PROVIDER'])
  expect(reports).toHaveLength(2)
  editor.setLanguage(null)
  await expect.poll(active).toEqual([])
  expect(editor.getText()).toBe('const n = 42')
})

test('the language can be diagnosed and changed before the first character', async () => {
  editor = new Editor(host, { languageId: 'python', onDiagnostic })
  await expect
    .poll(() => reports)
    .toMatchObject([{ code: 'MISSING_LANGUAGE_PROVIDER', languageId: 'python' }])
  editor.setLanguage('typescript')
  editor.add(typescript())
  await expect.poll(active).toEqual([])
  expect(editor.getPresentationState()).toBe('empty')
  editor.insertText('let value = 42')
  expect(editor.getState().languageId).toBe('typescript')
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  expect(reports).toHaveLength(1)
})

test('provider checks wait for registration, accept aliases and detect the wrong grammar', async () => {
  editor = new Editor(host, { defaultText: 'const n = 42', languageId: 'ts', onDiagnostic })
  editor.add(typescript())
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  expect(reports).toEqual([])
  editor.setLanguage('python')
  await expect
    .poll(() => reports)
    .toMatchObject([{ code: 'MISSING_LANGUAGE_PROVIDER', languageId: 'python' }])
  editor.setLanguage('typescript')
  await expect.poll(active).toEqual([])
  editor.setLanguage('missing')
  editor.dispose()
  await nextFrame()
  expect(reports).toHaveLength(1)
})

test('a visible zero-height container reports once per collapse and clears on resize', async () => {
  host.style.height = '0px'
  editor = new Editor(host, { defaultText: 'abc', onDiagnostic })
  await expect.poll(active).toEqual(['ZERO_HOST_HEIGHT'])
  expect(reports[0]).toMatchObject({
    code: 'ZERO_HOST_HEIGHT',
    fix: expect.stringMatching(/height/),
  })
  host.style.width = '360px'
  await nextFrame()
  await nextFrame()
  expect(reports).toHaveLength(1)
  host.style.height = '150px'
  await expect.poll(active).toEqual([])
  host.style.height = '0px'
  await expect.poll(active).toEqual(['ZERO_HOST_HEIGHT'])
  expect(reports).toHaveLength(2)
  editor.update({ height: 'content' })
  await expect.poll(active).toEqual([])
})

test('awaiting a mount, a hidden panel and content sizing are ordinary states', async () => {
  host.remove()
  host.style.height = '0px'
  editor = new Editor(host, { onDiagnostic })
  await nextFrame()
  host.style.display = 'none'
  document.body.append(host)
  await nextFrame()
  await nextFrame()
  editor.update({ height: 'content' })
  host.style.display = 'flex'
  await nextFrame()
  await nextFrame()
  expect(reports).toEqual([])
  editor.update({ height: 'container' })
  await expect.poll(active).toEqual(['ZERO_HOST_HEIGHT'])
})

test('unhandled read-only writes warn once in development and become reportable again after recovery', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  editor = new Editor(host, { readOnly: true })
  editor.insertText('a')
  editor.replaceText('b')
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    '[Singapore]',
    expect.objectContaining({ code: 'READ_ONLY_EDIT' }),
  )
  editor.update({ readOnly: false })
  editor.update({ readOnly: true })
  editor.insertText('c')
  expect(warn).toHaveBeenCalledTimes(2)
})
