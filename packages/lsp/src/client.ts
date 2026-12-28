import {
  type PortableAbortSignal,
  createPortableAbortController,
  type PortableAbortController,
} from '@singapore-editor/core'
import type * as lsp from 'vscode-languageserver-protocol'
import {
  clientSupportsDidSave,
  defaultClientCapabilities,
  documentSyncOptionsFromCapabilities,
  mergeClientCapabilities,
} from './capabilities'
import {
  createMethodNotFoundResponse,
  createNotificationMessage,
  createInternalErrorResponse,
  createRequestMessage,
  createResponseMessage,
  isNotificationMessage,
  isRequestMessage,
  isResponseMessage,
  LspRequestCancelledError,
  LspRequestTimeoutError,
  responseResult,
  type LspRequestId,
} from './protocol'
import { createLspContentChangesInSnapshot } from './positions'
import { measureLspPerformance } from './performanceDiagnostics'
import type {
  LspDocumentChange,
  LspDocumentSaveSync,
  LspDocument,
  LspDocumentSyncMode,
  LspNotificationHandler,
  LspRequestHandle,
  LspServerMessageHandler,
  LspServerRequestHandler,
  LspClientWorkspace,
  LspTransport,
  LspUnhandledNotificationHandler,
} from './types'
import { LspWorkspace } from './workspace'

const CANCEL_REQUEST = '$/cancelRequest'
const SHUTDOWN = 'shutdown'

export type LspClientState = 'disconnected' | 'initializing' | 'ready' | 'failed'

export type LspClientConfig = {
  readonly rootUri?: lsp.DocumentUri | null
  readonly workspaceFolders?: readonly lsp.WorkspaceFolder[] | null
  readonly clientInfo?: lsp.InitializeParams['clientInfo']
  readonly initializationOptions?: unknown
  readonly capabilities?: lsp.ClientCapabilities
  readonly timeoutMs?: number
  readonly processId?: number | null
  readonly locale?: string
  readonly workspace?: LspClientWorkspace
  readonly notificationHandlers?: Readonly<Record<string, LspNotificationHandler<LspClient>>>
  readonly unhandledNotification?: LspUnhandledNotificationHandler<LspClient>
  readonly serverMessageHandler?: LspServerMessageHandler<LspClient>
  readonly serverRequestHandlers?: Readonly<Record<string, LspServerRequestHandler<LspClient>>>
}

type Connection = {
  readonly transport: LspTransport
  readonly epoch: number
}

type PendingRequest = {
  readonly method: string
  readonly timeout: ReturnType<typeof setTimeout>
  readonly resolve: (result: unknown) => void
  readonly reject: (error: unknown) => void
  readonly abortCleanup?: () => void
}

export type RequestOptions = {
  /** Override the client's response deadline. Expiry rejects with LspRequestTimeoutError. */
  readonly timeoutMs?: number
  /** A sent request rejects with LspRequestCancelledError on abort. A pending read can reject with the signal’s reason. */
  readonly signal?: PortableAbortSignal
}

export class LspClient {
  public readonly workspace: LspClientWorkspace
  public serverCapabilities: lsp.ServerCapabilities | null = null
  public initializeResult: lsp.InitializeResult | null = null

  private readonly config: LspClientConfig
  private readonly timeoutMs: number
  private readonly clientCapabilities: lsp.ClientCapabilities
  private transport: LspTransport | null = null
  private state: LspClientState = 'disconnected'
  private nextRequestId = 1
  private initializePromise: Promise<void> | null = null
  private connectionEpoch = 0
  private shutdownSent = false
  private syncMode: LspDocumentSyncMode = 'none'
  private syncOpenClose = false
  private syncSave: LspDocumentSaveSync = { enabled: false, includeText: false }
  private readonly pendingRequests = new Map<LspRequestId, PendingRequest>()
  private readonly syncedDocuments = new Set<lsp.DocumentUri>()

  public constructor(config: LspClientConfig = {}) {
    this.config = config
    this.timeoutMs = config.timeoutMs ?? 3000
    this.clientCapabilities = mergeClientCapabilities(
      defaultClientCapabilities(),
      this.config.capabilities,
    )
    this.workspace = config.workspace ?? new LspWorkspace()
    this.workspace.attachClient(this)
    this.receiveMessage = this.receiveMessage.bind(this)
  }

  public get connected(): boolean {
    return this.transport !== null
  }

  public get initialized(): boolean {
    return this.state === 'ready'
  }

  public get initialization(): Promise<void> | null {
    return this.initializePromise
  }

  public connect(transport: LspTransport): Promise<void> {
    this.disconnect()
    this.transport = transport
    this.state = 'initializing'
    transport.subscribe(this.receiveMessage)
    this.initializePromise = this.initialize(this.connectionEpoch)
    return this.initializePromise
  }

  public disconnect(): void {
    this.connectionEpoch++
    const transport = this.transport
    if (transport) transport.unsubscribe(this.receiveMessage)

    this.transport = null
    this.state = 'disconnected'
    this.initializePromise = null
    this.shutdownSent = false
    this.initializeResult = null
    this.serverCapabilities = null
    this.syncMode = 'none'
    this.syncOpenClose = false
    this.syncSave = { enabled: false, includeText: false }
    this.syncedDocuments.clear()
    this.rejectPendingRequests(new Error('LSP client disconnected'))
    this.workspace.disconnected()
  }

  public async shutdown(): Promise<void> {
    if (!this.transport) return

    await this.request(SHUTDOWN)
    this.sendNotification('exit')
    this.disconnect()
  }

  public request<TResult = unknown, TParams = unknown>(
    method: string,
    params?: TParams,
    options: RequestOptions = {},
  ): Promise<TResult> {
    return this.requestHandle<TResult, TParams>(method, params, options).response
  }

  public requestHandle<TResult = unknown, TParams = unknown>(
    method: string,
    params?: TParams,
    options: RequestOptions = {},
  ): LspRequestHandle<TResult> {
    const id = this.allocateRequestId()
    const cancellation = createPortableAbortController()
    const release = forwardCancellation(options.signal, cancellation)
    let response: Promise<TResult>
    try {
      response = this.sendHandledRequest<TResult>(id, method, params, {
        ...options,
        signal: cancellation.signal,
      })
    } catch (error) {
      release?.()
      throw error
    }
    if (release) void response.then(release, release)

    return {
      id,
      response,
      cancel: () => cancellation.abort(new LspRequestCancelledError()),
    }
  }

  public notify<TParams = unknown>(method: string, params?: TParams): Promise<void> {
    if (!this.transport) return Promise.reject(new Error('LSP client is not connected'))
    const connection = { transport: this.transport, epoch: this.connectionEpoch }
    const send = () => this.notifyReady(method, params, connection)
    if (this.state === 'ready') return send()

    return this.awaitInitialization().then(send)
  }

  public notification<TParams = unknown>(method: string, params?: TParams): Promise<void> {
    return this.notify(method, params)
  }

  public hasCapability(name: keyof lsp.ServerCapabilities): boolean | null {
    if (!this.serverCapabilities) return null
    return Boolean(this.serverCapabilities[name])
  }

  public didOpenDocument(document: LspDocument): void {
    this.requireDocumentSyncReady()
    if (this.syncedDocuments.has(document.uri)) return
    if (!this.shouldTrackDocumentSync()) return

    if (!this.syncOpenClose) {
      this.syncedDocuments.add(document.uri)
      return
    }

    this.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: document.uri,
        languageId: document.languageId,
        version: document.version,
        text: documentPayloadText(document),
      },
    })
    this.syncedDocuments.add(document.uri)
  }

  public didChangeDocument(document: LspDocument, change: LspDocumentChange): void {
    this.requireDocumentSyncReady()
    if (this.syncMode === 'none') return
    if (!this.syncedDocuments.has(document.uri)) return

    this.sendNotification('textDocument/didChange', {
      textDocument: { uri: document.uri, version: document.version },
      contentChanges: this.contentChangesForDocumentChange(document, change),
    })
  }

  public didSaveDocument(document: LspDocument): void {
    this.requireDocumentSyncReady()
    if (!this.syncSave.enabled) return
    if (!this.syncedDocuments.has(document.uri)) return

    this.sendNotification('textDocument/didSave', {
      textDocument: { uri: document.uri },
      ...(this.syncSave.includeText ? { text: documentPayloadText(document) } : {}),
    })
  }

  public didCloseDocument(document: LspDocument): void {
    if (this.state !== 'ready') return
    if (!this.syncedDocuments.has(document.uri)) return
    if (!this.syncOpenClose || this.transport?.isClosed?.()) {
      this.syncedDocuments.delete(document.uri)
      return
    }

    this.sendNotification('textDocument/didClose', {
      textDocument: { uri: document.uri },
    })
    this.syncedDocuments.delete(document.uri)
  }

  private requireDocumentSyncReady(): void {
    if (this.state === 'ready') return
    const message = 'Language-server document synchronization requires readiness'
    if (typeof DOMException !== 'undefined') throw new DOMException(message, 'InvalidStateError')
    const error = new Error(message)
    error.name = 'InvalidStateError'
    throw error
  }

  private async initialize(epoch: number): Promise<void> {
    const transport = this.transport
    try {
      const result = await this.requestInner<lsp.InitializeResult>(
        'initialize',
        this.initializeParams(),
      )
      if (this.connectionEpoch !== epoch || this.transport !== transport)
        throw new LspRequestCancelledError()
      this.applyInitializeResult(result)
      this.sendNotification('initialized', {})
      this.workspace.connected()
    } catch (error) {
      if (this.connectionEpoch === epoch && this.transport === transport) this.state = 'failed'
      throw error
    }
  }

  private initializeParams(): lsp.InitializeParams {
    return {
      processId: this.config.processId ?? null,
      clientInfo: this.config.clientInfo ?? { name: '@singapore-editor/lsp' },
      locale: this.config.locale,
      rootUri: this.config.rootUri ?? null,
      capabilities: this.clientCapabilities,
      initializationOptions: this.config.initializationOptions,
      workspaceFolders: this.config.workspaceFolders ? [...this.config.workspaceFolders] : null,
    }
  }

  private applyInitializeResult(result: lsp.InitializeResult): void {
    this.initializeResult = result
    this.serverCapabilities = result.capabilities
    const sync = documentSyncOptionsFromCapabilities(result.capabilities)
    this.syncMode = sync.change
    this.syncOpenClose = sync.openClose
    this.syncSave = clientSupportsDidSave(this.clientCapabilities)
      ? sync.save
      : { enabled: false, includeText: false }
    this.state = 'ready'
  }

  private shouldTrackDocumentSync(): boolean {
    return this.syncOpenClose || this.syncMode !== 'none' || this.syncSave.enabled
  }

  private contentChangesForDocumentChange(
    document: LspDocument,
    change: LspDocumentChange,
  ): readonly lsp.TextDocumentContentChangeEvent[] {
    return measureLspPerformance(
      'lsp.createContentChanges',
      () => this.createContentChanges(document, change),
      () => ({
        syncMode: this.syncMode,
        editCount: change.edits.length,
        length: document.textSnapshot.length,
      }),
    )
  }

  private createContentChanges(
    document: LspDocument,
    change: LspDocumentChange,
  ): readonly lsp.TextDocumentContentChangeEvent[] {
    return createLspContentChangesInSnapshot(change.previousSnapshot, document, {
      incremental: this.syncMode === 'incremental',
      edits: change.edits,
    })
  }

  private requestInner<TResult>(
    method: string,
    params: unknown,
    options: RequestOptions = {},
  ): Promise<TResult> {
    return this.requestInnerWithId(this.allocateRequestId(), method, params, options)
  }

  private sendHandledRequest<TResult>(
    id: LspRequestId,
    method: string,
    params: unknown,
    options: RequestOptions & { readonly signal: PortableAbortSignal },
  ): Promise<TResult> {
    if (!this.transport) return Promise.reject(new Error('LSP client is not connected'))
    const transport = this.transport
    const initialization = this.initializePromise
    const epoch = this.connectionEpoch
    let message: string
    try {
      message = JSON.stringify(createRequestMessage(id, method, params))
    } catch (error) {
      return Promise.reject(error)
    }
    const captured: unknown = JSON.parse(message)
    const uri =
      typeof captured === 'object' && captured !== null && 'params' in captured
        ? textDocumentRequestUri(method, captured.params)
        : null
    const send = () => {
      if (
        this.connectionEpoch !== epoch ||
        this.transport !== transport ||
        this.initializePromise !== initialization
      )
        return Promise.reject(new LspRequestCancelledError())
      return this.sendReadyHandledRequest<TResult>(id, method, message, uri, options)
    }
    if (this.state === 'ready') return send()
    return this.awaitInitialization().then(send)
  }

  private sendReadyHandledRequest<TResult>(
    id: LspRequestId,
    method: string,
    message: string,
    uri: string | null,
    options: RequestOptions & { readonly signal: PortableAbortSignal },
  ): Promise<TResult> {
    if (options.signal.aborted) return Promise.reject(new LspRequestCancelledError())
    const transport = this.transport
    const initialization = this.initializePromise
    const epoch = this.connectionEpoch
    const prepared = uri ? this.workspace.prepareDocumentRequest(uri, options.signal) : undefined
    const send = () => {
      if (
        options.signal.aborted ||
        this.connectionEpoch !== epoch ||
        this.transport !== transport ||
        this.initializePromise !== initialization
      )
        return Promise.reject(new LspRequestCancelledError())
      return this.sendEncodedRequest<TResult>(id, method, message, options)
    }
    if (prepared?.kind === 'pending')
      return prepared.ready.then((read) => {
        if (!read.isCurrent()) throw new LspRequestCancelledError()
        return send()
      })
    if (prepared?.kind === 'ready' && !prepared.read.isCurrent())
      return Promise.reject(new LspRequestCancelledError())
    return send()
  }

  private requestInnerWithId<TResult>(
    id: LspRequestId,
    method: string,
    params: unknown,
    options: RequestOptions,
  ): Promise<TResult> {
    const message = createRequestMessage(id, method, params)
    return this.sendEncodedRequest<TResult>(id, method, JSON.stringify(message), options)
  }

  private sendEncodedRequest<TResult>(
    id: LspRequestId,
    method: string,
    message: string,
    options: RequestOptions,
  ): Promise<TResult> {
    const transport = this.requireTransport()

    return new Promise<TResult>((resolve, reject) => {
      const pending = this.createPendingRequest(
        id,
        method,
        (result) => resolve(result as TResult),
        reject,
        options,
      )
      this.pendingRequests.set(id, pending)
      if (method === SHUTDOWN) this.shutdownSent = true
      this.sendMessage(transport, message, id)
    })
  }

  private allocateRequestId(): LspRequestId {
    const id = this.nextRequestId
    this.nextRequestId += 1
    return id
  }

  private createPendingRequest(
    id: LspRequestId,
    method: string,
    resolve: (result: unknown) => void,
    reject: (error: unknown) => void,
    options: RequestOptions,
  ): PendingRequest {
    // @justification Bounds unanswered server requests. Completing or dropping a request clears its deadline.
    const timeout = setTimeout(() => this.timeoutRequest(id), options.timeoutMs ?? this.timeoutMs)
    const pending: PendingRequest = { method, timeout, resolve, reject }
    if (!options.signal) return pending

    const abort = () => this.abortRequest(id)
    options.signal.addEventListener('abort', abort, { once: true })
    return { ...pending, abortCleanup: () => options.signal?.removeEventListener('abort', abort) }
  }

  private sendMessage(transport: LspTransport, message: string, id: LspRequestId): void {
    const connection = { transport, epoch: this.connectionEpoch }
    try {
      transport.send(message)
    } catch (error) {
      const failed = this.takePendingRequest(id)
      this.handleTransportSendError(connection)
      failed?.reject(error)
    }
  }

  private sendNotification(
    method: string,
    params?: unknown,
    connection: Connection = { transport: this.requireTransport(), epoch: this.connectionEpoch },
  ): void {
    try {
      this.writeNotification(method, params, connection)
    } catch (error) {
      this.handleTransportSendError(connection)
      throw error
    }
  }

  private writeNotification(method: string, params: unknown, connection: Connection): void {
    if (!this.isCurrentConnection(connection)) throw new LspRequestCancelledError()
    const message = JSON.stringify(createNotificationMessage(method, params))
    if (!this.isCurrentConnection(connection)) throw new LspRequestCancelledError()
    connection.transport.send(message)
  }

  private notifyReady(method: string, params: unknown, connection: Connection): Promise<void> {
    try {
      this.sendNotification(method, params, connection)
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(error)
    }
  }

  private receiveMessage(message: string): void {
    const parsed = JSON.parse(message) as unknown
    if (isResponseMessage(parsed)) {
      this.handleResponse(parsed)
      return
    }
    if (isNotificationMessage(parsed)) {
      this.handleNotification(parsed)
      return
    }
    if (isRequestMessage(parsed)) {
      this.handleRequest(parsed)
    }
  }

  private handleResponse(message: lsp.ResponseMessage): void {
    if (message.id === null) return

    const pending = this.takePendingRequest(message.id)
    if (!pending) return

    try {
      pending.resolve(responseResult(message))
    } catch (error) {
      pending.reject(error)
    }
  }

  private handleNotification(message: lsp.NotificationMessage): void {
    const handler = this.config.notificationHandlers?.[message.method]
    if (handler?.(this, message.params, message)) return
    if (this.handleDefaultNotification(message)) return
    this.config.unhandledNotification?.(this, message.method, message.params, message)
  }

  private handleDefaultNotification(message: lsp.NotificationMessage): boolean {
    if (message.method === 'window/logMessage') return this.handleServerMessage(message)
    if (message.method === 'window/showMessage') return this.handleServerMessage(message)
    return false
  }

  private handleServerMessage(message: lsp.NotificationMessage): boolean {
    this.config.serverMessageHandler?.(this, {
      method: message.method as 'window/logMessage' | 'window/showMessage',
      type: messageType(message.params),
      message: messageText(message.params),
      params: message.params,
    })
    return true
  }

  private handleRequest(message: lsp.RequestMessage): void {
    if (!this.transport) return
    const connection = { transport: this.transport, epoch: this.connectionEpoch }
    const handler = this.config.serverRequestHandlers?.[message.method]
    if (!handler) {
      this.sendServerResponse(createMethodNotFoundResponse(message.id, message.method), connection)
      return
    }

    let result: unknown
    try {
      result = handler(this, message.params, message)
    } catch (error) {
      this.sendServerResponse(createInternalErrorResponse(message.id, error), connection)
      return
    }

    void Promise.resolve(result).then(
      (result) => this.sendServerResponse(createResponseMessage(message.id, result), connection),
      (error) =>
        this.sendServerResponse(createInternalErrorResponse(message.id, error), connection),
    )
  }

  private sendServerResponse(message: lsp.ResponseMessage, connection: Connection): void {
    if (!this.isCurrentConnection(connection)) return

    try {
      const encoded = JSON.stringify(message)
      if (!this.isCurrentConnection(connection)) return
      connection.transport.send(encoded)
    } catch {
      this.handleTransportSendError(connection)
    }
  }

  private timeoutRequest(id: LspRequestId): void {
    const pending = this.takePendingRequest(id)
    if (!pending) return

    pending.reject(new LspRequestTimeoutError(pending.method))
    this.sendCancellation(id)
  }

  private abortRequest(id: LspRequestId): void {
    const pending = this.takePendingRequest(id)
    if (!pending) return

    pending.reject(new LspRequestCancelledError())
    this.sendCancellation(id)
  }

  // Only after local settlement. A transport may deliver a reply inside send().
  private sendCancellation(id: LspRequestId): void {
    const transport = this.transport
    if (!transport || !this.initialized) return

    const connection = { transport, epoch: this.connectionEpoch }
    try {
      if (transport.isClosed?.() || this.shutdownSent) return
      this.writeNotification(CANCEL_REQUEST, { id }, connection)
    } catch {
      // Cancellation is advisory. A failed notification must leave other requests alone.
    }
  }

  private takePendingRequest(id: LspRequestId): PendingRequest | undefined {
    const pending = this.pendingRequests.get(id)
    if (!pending) return undefined

    this.pendingRequests.delete(id)
    clearTimeout(pending.timeout)
    pending.abortCleanup?.()
    return pending
  }

  private rejectPendingRequests(error: Error): void {
    for (const id of this.pendingRequests.keys()) this.takePendingRequest(id)?.reject(error)
  }

  private isCurrentConnection(connection: Connection): boolean {
    return this.connectionEpoch === connection.epoch && this.transport === connection.transport
  }

  private handleTransportSendError(connection: Connection): void {
    if (this.isCurrentConnection(connection)) this.disconnect()
  }

  private awaitInitialization(): Promise<void> {
    if (this.initializePromise) return this.initializePromise
    return Promise.reject(new Error('LSP client is not initialized'))
  }

  private requireTransport(): LspTransport {
    if (this.transport) return this.transport
    throw new Error('LSP client is not connected')
  }
}

function forwardCancellation(
  signal: PortableAbortSignal | undefined,
  controller: PortableAbortController,
): (() => void) | undefined {
  if (!signal) return undefined
  const abort = () => controller.abort(signal.reason)
  if (signal.aborted) {
    abort()
    return undefined
  }
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  return () => signal.removeEventListener('abort', abort)
}

function textDocumentRequestUri(method: string, params: unknown): string | null {
  if (!method.startsWith('textDocument/') || typeof params !== 'object' || params === null)
    return null
  if (!('textDocument' in params)) return null
  const document = params.textDocument
  if (typeof document !== 'object' || document === null || !('uri' in document)) return null
  return typeof document.uri === 'string' ? document.uri : null
}

// didOpen and didSave with text carry the whole document by protocol definition.
function documentPayloadText(document: LspDocument): string {
  return document.textSnapshot.readRange(0, document.textSnapshot.length)
}

const messageText = (params: unknown): string | null => {
  if (!isRecord(params)) return null
  return typeof params.message === 'string' ? params.message : null
}

const messageType = (params: unknown): number => {
  if (!isRecord(params)) return 3
  return typeof params.type === 'number' ? params.type : 3
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
