import { createWorkerLspTransport, type LspWorkerLike } from '@singapore-editor/lsp/worker'
import {
  LSP_SERVER_EXITED,
  LspClient,
  type LspServerMessageNotification,
} from '@singapore-editor/lsp'
import { TypeScriptVersion } from '../../src/version'
import { SET_WORKSPACE_FILES } from '../../src/worker/customMethods'
import { coreClientCapabilities, type ParitySession } from './contract'
import { CORE_PROJECT, openAndEditCoreProject } from './cases/project'
import { diagnosticsFromReport } from './validators'

export function createWorkerParityFixture({
  worker,
  rootUri = 'file:///',
  version = TypeScriptVersion.Six,
  canonicalPaths,
}: {
  readonly worker: LspWorkerLike
  readonly rootUri?: string
  readonly version?: TypeScriptVersion
  readonly canonicalPaths?: Readonly<Record<string, string>>
}) {
  const root = rootUri.endsWith('/') ? rootUri : `${rootUri}/`
  const messages: LspServerMessageNotification[] = []
  const transport = createWorkerLspTransport(worker)
  const client = new LspClient({
    rootUri,
    timeoutMs: 20_000,
    initializationOptions: {
      canonicalPaths,
      diagnosticDelayMs: version === TypeScriptVersion.Six ? 0 : undefined,
    },
    serverMessageHandler: (_, message) => messages.push(message),
    serverRequestHandlers: { 'workspace/diagnostic/refresh': () => null },
    notificationHandlers: { [LSP_SERVER_EXITED]: (connected) => connected.disconnect() },
    capabilities: coreClientCapabilities(),
  })
  const session: ParitySession = {
    client,
    get capabilities() {
      return client.serverCapabilities
    },
    uri: (path) => new URL(path, root).href,
    diagnostics: async () =>
      diagnosticsFromReport(
        await client.request('textDocument/diagnostic', {
          textDocument: { uri: session.uri(CORE_PROJECT.mainPath) },
        }),
      ),
  }
  return {
    client,
    session,
    messages,
    async initialize(): Promise<void> {
      await client.connect(transport)
      await client.notify(SET_WORKSPACE_FILES, {
        files: CORE_PROJECT.files.map((file) => ({
          path: decodeURIComponent(new URL(file.path, root).pathname),
          text: file.text,
        })),
      })
      await openAndEditCoreProject(session)
    },
    dispose(): void {
      client.disconnect()
      transport.close()
      worker.terminate?.()
    },
  }
}
