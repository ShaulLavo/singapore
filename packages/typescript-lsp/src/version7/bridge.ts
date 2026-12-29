import { fileUriToPath } from '@singapore-editor/lsp'
import type * as lsp from 'vscode-languageserver-protocol'
import {
  SET_WORKSPACE_FILES,
  UPSERT_WORKSPACE_FILES,
  DELETE_WORKSPACE_FILES,
} from '../worker/customMethods'
import { isRecord, JSON_RPC_VERSION, parseIncomingMessage } from '../worker/protocol'
import { canonicalPathsFrom, filesFromParams, pathsFromParams } from '../worker/workspaceMessages'
import { assertTypeScript7Options } from '../version'
import { ProjectFiles } from './files'

export const Method = {
  Open: 'textDocument/didOpen',
  Change: 'textDocument/didChange',
  Close: 'textDocument/didClose',
  Rename: 'textDocument/rename',
  Definition: 'textDocument/definition',
  TypeDefinition: 'textDocument/typeDefinition',
  Implementation: 'textDocument/implementation',
  References: 'textDocument/references',
  CodeAction: 'textDocument/codeAction',
  WorkspaceSymbol: 'workspace/symbol',
  Diagnostic: 'textDocument/diagnostic',
  Cancel: '$/cancelRequest',
  Refresh: 'workspace/diagnostic/refresh',
  Initialize: 'initialize',
  Register: 'client/registerCapability',
  Watch: 'workspace/didChangeWatchedFiles',
  Configure: 'workspace/didChangeConfiguration',
  Shutdown: 'shutdown',
  Exit: 'exit',
} as const

type CommandHost = {
  start: (files: ProjectFiles, cwd: string) => void
  send: (message: string) => void
  post: (message: unknown) => void
}

// A connection can outlive all its views. The fixed configuration belongs to
// the worker, including an initial registration during the pool's idle grace.
function registersConfiguration(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.registrations)) return false
  return (
    value.registrations.length > 0 &&
    value.registrations.every((item: unknown) => isRecord(item) && item.method === Method.Configure)
  )
}

function projectRoot(params: Record<string, unknown>) {
  if (typeof params.rootUri !== 'string') return '/'
  const root = fileUriToPath(params.rootUri)
  if (!root?.startsWith('/'))
    throw new TypeError('The TypeScript 7 workspace must have a local file URI.')
  return root
}

export class CommandBridge {
  #files?: ProjectFiles
  #beforeSeed?: string[]
  #exiting = false

  constructor(private readonly host: CommandHost) {}

  get exiting() {
    return this.#exiting
  }

  receive(data: unknown) {
    const packet = parseIncomingMessage(data)
    if (!isRecord(packet)) throw new TypeError('Expected a language server message.')
    const { method, params } = packet
    if (method === Method.Initialize && isRecord(params)) return this.#initialize(packet, params)
    if (method === Method.Exit) this.#exiting = true
    if (method === Method.Shutdown) this.#releaseSeed()
    if (this.#files && method === SET_WORKSPACE_FILES) {
      const changes = this.#files.replace(filesFromParams(params))
      if (!this.#beforeSeed) return this.#notify(changes)
      return this.#releaseSeed()
    }
    if (this.#files && method === UPSERT_WORKSPACE_FILES)
      return this.#notify(this.#files.upsert(filesFromParams(params)))
    if (this.#files && method === DELETE_WORKSPACE_FILES)
      return this.#notify(this.#files.remove(pathsFromParams(params)))
    const message = typeof data === 'string' ? data : JSON.stringify(packet)
    if (this.#beforeSeed && !this.#exiting) this.#beforeSeed.push(message)
    else this.host.send(message)
  }

  // A client may shut down before its workspace callback ever runs.
  #releaseSeed() {
    const pending = this.#beforeSeed
    if (!pending) return
    this.#beforeSeed = undefined
    for (const message of pending) this.host.send(message)
  }

  #initialize(packet: Record<string, unknown>, params: Record<string, unknown>) {
    if (this.#files) throw new Error('The TypeScript worker has already initialized.')
    const options = isRecord(params.initializationOptions) ? params.initializationOptions : {}
    assertTypeScript7Options(options)
    this.#files = new ProjectFiles(canonicalPathsFrom(options.canonicalPaths))
    // The plugin seeds the folder in onConnected, after the client sends
    // initialized and the first didOpen. Direct clients do not promise a seed.
    if (options.expectWorkspace === true) this.#beforeSeed = []
    this.host.start(this.#files, projectRoot(params))
    this.host.send(
      JSON.stringify({
        ...packet,
        params: { ...params, initializationOptions: { runExternalCode: false } },
      }),
    )
  }

  #notify(changes: readonly lsp.FileEvent[]) {
    if (!changes.length || this.#beforeSeed) return
    this.host.send(
      JSON.stringify({
        jsonrpc: JSON_RPC_VERSION,
        method: Method.Watch,
        params: { changes },
      }),
    )
  }

  answer(message: string) {
    const packet: unknown = JSON.parse(message)
    if (
      isRecord(packet) &&
      packet.method === Method.Register &&
      'id' in packet &&
      registersConfiguration(packet.params)
    ) {
      this.host.send(JSON.stringify({ jsonrpc: JSON_RPC_VERSION, id: packet.id, result: null }))
      return
    }
    this.host.post(packet)
  }
}
