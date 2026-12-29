import type * as lsp from 'vscode-languageserver-protocol'
import type { LanguageService, LanguageServiceOptions } from 'ts-rust-wasm/core'
import { delay } from '../worker/delay'
import {
  isRecord,
  isRequestMessage,
  JSON_RPC_VERSION,
  parseIncomingMessage,
  requestId,
  responseErrorFromThrown,
  type JsonRpcRequestId,
} from '../worker/protocol'
import { CommandBridge, Method } from './bridge'
import { RustWorkspace } from './rustWorkspace'
import { initializeRust } from './rustCapabilities'

type Host = {
  create: (options: LanguageServiceOptions) => Promise<LanguageService>
  post: (message: unknown) => void
  fatal: (error: unknown) => void
  close: () => void
}

const DEBOUNCE = 150

/** Serial calls into one service. Cancellation can arrive while the module is loading. */
export class RustSession {
  readonly #bridge: CommandBridge
  readonly #batch: string[] = []
  #workspace!: RustWorkspace
  #cwd!: string
  // The bridge can buffer a request until the first workspace seed. The
  // client can cancel and reuse its ID before that request reaches Wasm.
  readonly #pending = new Map<JsonRpcRequestId, JsonRpcRequestId>()
  #serial = 0
  #tail = Promise.resolve()
  #service?: LanguageService
  #refresh = false
  #refreshId = 0
  #wake?: () => void
  #closed = false

  constructor(private readonly host: Host) {
    this.#bridge = new CommandBridge({
      start: (files, cwd) => {
        this.#workspace = new RustWorkspace(files)
        this.#cwd = cwd
      },
      post: host.post,
      send: (message) => this.#batch.push(message),
    })
  }

  receive(input: unknown) {
    const packet = parseIncomingMessage(input)
    if (this.#closed || !isRecord(packet) || typeof packet.method !== 'string') return
    if (packet.method === Method.Cancel) {
      const id = isRecord(packet.params) ? packet.params.id : null
      for (const [ticket, clientId] of this.#pending) {
        if (clientId === id) this.#pending.delete(ticket)
      }
      return
    }
    const id = isRequestMessage(packet) ? requestId(packet) : null
    let queued = packet
    if (id !== null) {
      const ticket = ++this.#serial
      this.#pending.set(ticket, id)
      queued = { ...packet, id: ticket }
    }
    if (packet.method === Method.Exit) this.#pending.clear()
    this.#tail = this.#tail
      .then(() => this.#dispatch(queued))
      .catch((error: unknown) => {
        this.#closed = true
        this.#pending.clear()
        this.#wake?.()
        this.host.fatal(error)
      })
    return this.#tail
  }

  // Serialize source changes with the requests that consume them. A delayed
  // rename keeps the URI and version of the text that the compiler analyzed.
  async #dispatch(packet: unknown) {
    if (this.#closed) return
    this.#bridge.receive(packet)
    for (const message of this.#batch) {
      const command = parseIncomingMessage(message)
      if (!isRecord(command) || typeof command.method !== 'string') continue
      const id = isRequestMessage(command) ? requestId(command) : null
      await this.#handle(command.method, command.params, id)
    }
    this.#batch.length = 0
  }

  async #handle(method: string, params: unknown, ticket: JsonRpcRequestId | null) {
    if (this.#closed) return
    if (ticket === null) return this.#notify(method, params)
    const id = this.#pending.get(ticket)
    if (id === undefined) return
    try {
      const result = await this.#request(method, params, ticket)
      if (this.#pending.delete(ticket))
        this.host.post({ jsonrpc: JSON_RPC_VERSION, id, result: result ?? null })
    } catch (error) {
      if (method === Method.Initialize || (isRecord(error) && error.fatal)) throw error
      if (!this.#pending.delete(ticket)) return
      const { code, message, data } = responseErrorFromThrown(error)
      if (method === Method.Diagnostic && isRecord(data) && data.outsideProject === true) {
        this.host.post({ jsonrpc: JSON_RPC_VERSION, id, result: { kind: 'full', items: [] } })
        return
      }
      this.host.post({ jsonrpc: JSON_RPC_VERSION, id, error: { code, message, data } })
    }
  }

  async #request(method: string, params: unknown, id: JsonRpcRequestId) {
    if (method === Method.Initialize) {
      const offered = isRecord(params) ? params.capabilities : undefined
      const capabilities = (offered ?? {}) as lsp.ClientCapabilities
      this.#refresh = capabilities.workspace?.diagnostics?.refreshSupport === true
      this.#service = await this.host.create({ cwd: this.#cwd, capabilities })
      return initializeRust(capabilities)
    }
    if (method === Method.Shutdown) {
      await this.#shutdown()
      return null
    }
    const service = this.#service
    if (!service) throw new Error('The language service has not initialized.')
    await this.#workspace.sync(service)
    if (!this.#pending.has(id)) return null
    const document = this.#workspace.requestDocument(params)
    const result = await service.request(method, params)
    return this.#workspace.reply(method, result, document)
  }

  async #notify(method: string, params: unknown) {
    if (method === Method.Exit) {
      this.#closed = true
      await this.#shutdown()
      this.host.close()
      return
    }
    if (!this.#service) return
    switch (method) {
      case Method.Open:
        this.#workspace.open(params)
        break
      case Method.Change:
        this.#workspace.change(params)
        break
      case Method.Close:
        this.#workspace.close(params)
        break
      case Method.Watch:
        this.#workspace.changedFiles()
        break
      default:
        return
    }
    if (
      this.#refresh &&
      (method === Method.Watch || method === Method.Close || this.#workspace.count > 1)
    )
      void this.#scheduleRefresh()
  }

  async #scheduleRefresh() {
    this.#wake?.()
    const id = ++this.#refreshId
    await delay(DEBOUNCE, (wake) => {
      this.#wake = wake
    })
    if (id !== this.#refreshId || this.#closed || !this.#service) return
    this.#wake = undefined
    this.host.post({ jsonrpc: JSON_RPC_VERSION, id, method: Method.Refresh })
  }

  async #shutdown() {
    const service = this.#service
    this.#service = undefined
    this.#wake?.()
    await service?.dispose()
  }
}
