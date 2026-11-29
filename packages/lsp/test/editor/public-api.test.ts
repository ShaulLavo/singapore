import { describe, expect, it } from 'vitest'

import {
  LanguageServerDocumentSyncController,
  type LanguageServerDocumentSyncControllerRegistration,
  type LanguageServerDocumentUriTransition,
} from '@singapore-editor/lsp/editor'
import type { LspWebSocketTransportOptions } from '@singapore-editor/lsp/websocket'
import type {
  ApplyWorkspaceEditRequest,
  ApplyWorkspaceEditResult,
  LanguageServerLaneHostOptions,
  LanguageServerDocumentSyncOptions,
  LanguageServerPluginOptions,
  LanguageServerRenamePrompt,
  OnApplyWorkspaceEdit,
  WorkspaceEditOriginGuard,
} from '@singapore-editor/lsp/editor'

describe('LanguageServerPluginOptions', () => {
  it('takes no WebSocket signal, because the connection owns the one it passes', () => {
    const options: LanguageServerPluginOptions['webSocketTransportOptions'] = {
      // @ts-expect-error The connection aborts its own signal; a caller's would be dropped.
      signal: AbortSignal.abort(),
    }
    const transportOptions: LspWebSocketTransportOptions = {
      protocols: ['lsp'],
      signal: AbortSignal.abort(),
    }
    // @ts-expect-error Pre-typed WebSocket transport options with a signal must not pass structural typing.
    const rejected: LanguageServerPluginOptions['webSocketTransportOptions'] = transportOptions

    expect(options).toBeDefined()
    expect(rejected).toBeDefined()
  })
})

describe('editor integration API', () => {
  it('exports synchronous document URI transition contracts from the editor entry', () => {
    type DocumentSyncTypes = [
      LanguageServerDocumentSyncControllerRegistration,
      LanguageServerDocumentSyncOptions,
      LanguageServerDocumentUriTransition,
    ]
    const types = null as unknown as DocumentSyncTypes

    expect(types).toBeNull()
    expect(new LanguageServerDocumentSyncController().transitionDocumentUri).toBeTypeOf('function')
  })

  it('exports the exact host request and settlement vocabulary', () => {
    type HostTypes = [
      ApplyWorkspaceEditRequest,
      ApplyWorkspaceEditResult,
      LanguageServerLaneHostOptions,
      LanguageServerRenamePrompt,
      OnApplyWorkspaceEdit,
      WorkspaceEditOriginGuard,
    ]
    const types = null as unknown as HostTypes

    expect(types).toBeNull()
  })
})
