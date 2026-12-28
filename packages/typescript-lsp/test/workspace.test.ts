import { expect, it, vi } from 'vitest'
import type { LspClient } from '@singapore-editor/lsp'
import { TypeScriptLspWorkspace } from '../src/workspace'

function client() {
  return {
    initialized: true,
    initializeResult: { capabilities: {} },
    notify: vi.fn().mockResolvedValue(undefined),
  }
}

it('seeds a shared connection once and retains it until its final borrower leaves', () => {
  const workspace = new TypeScriptLspWorkspace()
  workspace.setWorkspaceFiles([{ path: '/a.ts', text: 'a' }])
  const shared = client()
  const first = workspace.registerClient(shared as unknown as LspClient, undefined)
  const second = workspace.registerClient(shared as unknown as LspClient, undefined)
  workspace.syncClient(shared as unknown as LspClient)
  workspace.syncClient(shared as unknown as LspClient)
  expect(shared.notify).toHaveBeenCalledTimes(1)
  first.dispose()
  workspace.upsertWorkspaceFiles([{ path: '/a.ts', text: 'b' }])
  expect(shared.notify).toHaveBeenLastCalledWith('editor/typescript/upsertFiles', {
    files: [{ path: '/a.ts', text: 'b' }],
  })
  second.dispose()
  shared.notify.mockClear()
  workspace.upsertWorkspaceFiles([{ path: '/a.ts', text: 'c' }])
  expect(shared.notify).not.toHaveBeenCalled()
})

it('re-seeds after reconnect and a full replacement but skips unchanged contents', () => {
  const workspace = new TypeScriptLspWorkspace()
  const shared = client()
  workspace.registerClient(shared as unknown as LspClient, undefined)
  workspace.setWorkspaceFiles([{ path: '/a.ts', text: 'a' }])
  workspace.upsertWorkspaceFiles([{ path: '/a.ts', text: 'a' }])
  expect(shared.notify).toHaveBeenCalledTimes(1)
  shared.initializeResult = { capabilities: {} }
  workspace.syncClient(shared as unknown as LspClient)
  expect(shared.notify).toHaveBeenCalledTimes(2)
  workspace.setWorkspaceFiles([{ path: '/b.ts', text: 'b' }])
  expect(shared.notify).toHaveBeenCalledTimes(3)
})

it('keeps a newly registered client when an old lease is disposed twice', () => {
  const workspace = new TypeScriptLspWorkspace()
  const shared = client()
  const old = workspace.registerClient(shared as unknown as LspClient, undefined)
  old.dispose()
  workspace.registerClient(shared as unknown as LspClient, undefined)
  old.dispose()
  workspace.setWorkspaceFiles([{ path: '/a.ts', text: 'a' }])
  expect(shared.notify).toHaveBeenCalledTimes(1)
})

it('keeps alias writes across a new connection and accepts a return to the original source', () => {
  const workspace = new TypeScriptLspWorkspace()
  const first = client()
  const second = client()
  const source = '/src/lib.ts'
  const alias = '/link.ts'
  workspace.setWorkspaceFiles([
    { path: 'src/lib.ts', text: 'a' },
    { path: alias, text: 'a' },
  ])
  workspace.bindCanonicalPaths({ [alias]: source })
  const initial = first as unknown as LspClient
  const lease = workspace.registerClient(initial, undefined)
  workspace.syncClient(initial)
  workspace.upsertWorkspaceFiles([{ path: 'link.ts', text: 'b' }])
  lease.dispose()
  const resumed = second as unknown as LspClient
  workspace.registerClient(resumed, undefined)
  workspace.syncClient(resumed)
  expect(second.notify).toHaveBeenCalledExactlyOnceWith('editor/typescript/setWorkspaceFiles', {
    files: [
      { path: source, text: 'b' },
      { path: alias, text: 'b' },
    ],
  })
  workspace.upsertWorkspaceFiles([{ path: source, text: 'a' }])
  expect(second.notify).toHaveBeenLastCalledWith('editor/typescript/upsertFiles', {
    files: [{ path: source, text: 'a' }],
  })
  workspace.upsertWorkspaceFiles([
    { path: source, text: 'a' },
    { path: alias, text: 'c' },
  ])
  expect(second.notify).toHaveBeenLastCalledWith('editor/typescript/upsertFiles', {
    files: [
      { path: alias, text: 'c' },
      { path: source, text: 'a' },
    ],
  })
  expect(workspace.bindCanonicalPaths()).toEqual({ [alias]: source })
  expect(() => workspace.bindCanonicalPaths({ [alias]: '/other.ts' })).toThrow(
    /same canonical paths/,
  )
})

it('uses one file identity across relative paths, file URIs, deletion and reconnection', () => {
  const workspace = new TypeScriptLspWorkspace()
  const first = client()
  const second = client()
  workspace.registerClient(first as unknown as LspClient, undefined)
  workspace.setWorkspaceFiles([{ path: 'src/lib.ts', text: 'old' }])
  workspace.upsertWorkspaceFiles([{ path: 'file:///src/lib.ts', text: 'new' }])
  workspace.deleteWorkspaceFiles(['file:///src/lib.ts'])
  const resumed = second as unknown as LspClient
  workspace.registerClient(resumed, undefined)
  workspace.syncClient(resumed)
  expect(second.notify).toHaveBeenCalledExactlyOnceWith('editor/typescript/setWorkspaceFiles', {
    files: [],
  })
})

it('applies dot segments and validates an entire batch before changing the saved workspace', () => {
  const workspace = new TypeScriptLspWorkspace()
  const initial = [
    { path: 'src/lib.ts', text: 'old' },
    { path: 'link.ts', text: 'old' },
  ]
  workspace.setWorkspaceFiles(initial)
  const escape = 'file:///%2E%2E/src/lib.ts'
  expect(() => workspace.bindCanonicalPaths({ 'link.ts': escape })).toThrow(RangeError)
  workspace.bindCanonicalPaths({ 'link.ts': 'src/./lib.ts' })
  workspace.upsertWorkspaceFiles([{ path: 'folder/../link.ts', text: 'new' }])
  const invalid = [
    { path: 'src/lib.ts', text: 'bad' },
    { path: escape, text: 'bad' },
  ]
  expect(() => workspace.upsertWorkspaceFiles(invalid)).toThrow(RangeError)
  expect(() => workspace.setWorkspaceFiles(invalid)).toThrow(RangeError)
  expect(() => workspace.deleteWorkspaceFiles(['link.ts', '../lib.ts'])).toThrow(RangeError)
  const second = client()
  const resumed = second as unknown as LspClient
  workspace.registerClient(resumed, undefined)
  workspace.syncClient(resumed)
  expect(second.notify).toHaveBeenCalledExactlyOnceWith('editor/typescript/setWorkspaceFiles', {
    files: [
      { path: '/src/lib.ts', text: 'new' },
      { path: '/link.ts', text: 'new' },
    ],
  })
})
