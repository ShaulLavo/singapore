import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import * as lspApi from '../src/index.ts'
import {
  LspClient,
  LspWorkspace,
  arrayLspLineStarts,
  defaultClientCapabilities,
  offsetToLspPosition,
  type LspDocumentOpenSnapshotOptions,
  type LspDocumentTransitionOptions,
  type LspTextSnapshot,
  type LspTextEdit,
  type LspTransport,
  type LspWorkspaceDocumentAttachment,
  type LspWorkspaceSnapshotEditOptions,
  type LspWorkspaceUnchangedSourceOptions,
} from '../src/index.ts'

describe('public API facade', () => {
  it('exports the LSP client, workspace, transport types, and helpers', () => {
    const transport: LspTransport = {
      send: () => undefined,
      subscribe: () => undefined,
      unsubscribe: () => undefined,
    }
    const edit: LspTextEdit = { from: 0, to: 0, text: 'x' }

    expect(LspClient).toBeTypeOf('function')
    expect(LspWorkspace).toBeTypeOf('function')
    expect(lspApi.pathToFileUri('/main.ts')).toBe('file:///main.ts')
    expect(lspApi.parseWorkspaceEdit(null).ok).toBe(true)
    expect(lspApi.prepareWorkspaceTextReplay).toBeTypeOf('function')
    expect(defaultClientCapabilities().textDocument?.synchronization?.didSave).toBe(false)
    expect(offsetToLspPosition('abc', 1)).toEqual({ line: 0, character: 1 })
    expect(edit).toEqual({ from: 0, to: 0, text: 'x' })
    expect(transport).toBeTruthy()
  })

  it('exports only the snapshot and attachment workspace document surface', () => {
    const workspace = new LspWorkspace()
    const textSnapshot: LspTextSnapshot = {
      length: 3,
      readRange: (start, end) => 'one'.slice(start, end),
      forEachTextChunk: (visit) => visit('one', 0, 3),
    }
    const sourceSegment = {}
    const openOptions: LspDocumentOpenSnapshotOptions = {
      languageId: 'typescript',
      lineStarts: arrayLspLineStarts([0]),
      sourceRevision: 0,
      sourceSegment,
      textSnapshot,
      uri: 'file:///repo/public-api.ts',
    }
    const opened = workspace.openDocumentSnapshot(openOptions)
    const attachment: LspWorkspaceDocumentAttachment = opened.attachment
    const editOptions: LspWorkspaceSnapshotEditOptions = {
      edits: [],
      lineStarts: openOptions.lineStarts,
      logicalRevisionCount: 0,
      sourceRevision: 0,
      sourceSegment,
      textSnapshot,
    }
    const unchangedOptions: LspWorkspaceUnchangedSourceOptions = {
      lineStarts: openOptions.lineStarts,
      sourceRevision: 0,
      sourceSegment,
      textSnapshot,
    }
    const transitionOptions: LspDocumentTransitionOptions = {
      ...openOptions,
      sourceRevision: 0,
      sourceSegment: {},
      sourceTextVersion: 0,
      uri: 'file:///repo/public-api-renamed.ts',
    }

    expect(workspace.updateDocumentSnapshot(openOptions.uri, editOptions).version).toBe(0)
    expect(workspace.adoptUnchangedDocumentSource(openOptions.uri, unchangedOptions).version).toBe(
      0,
    )
    expect(workspace.transitionDocumentUri(attachment, transitionOptions).document.uri).toBe(
      transitionOptions.uri,
    )
    expect(workspace).not.toHaveProperty('openDocument')
    workspace.closeDocument(attachment)
  })

  it('keeps runtime transport and editor factories outside the root', () => {
    expect(lspApi).not.toHaveProperty('createLanguageServerPlugin')
    expect(lspApi).not.toHaveProperty('createWebSocketLspTransport')
    expect(lspApi).not.toHaveProperty('createWorkerLspTransport')
    expect(lspApi).not.toHaveProperty('createStdioLspTransport')
    expect(lspApi).not.toHaveProperty('LspFrameDecoder')
  })

  it('publishes exactly the portable, runtime transport, and editor entries', () => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
      readonly exports: Readonly<Record<string, object>>
    }
    expect(Object.keys(manifest.exports).toSorted()).toEqual([
      '.',
      './editor',
      './stdio',
      './websocket',
      './worker',
    ])
  })
})
