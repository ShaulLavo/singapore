import { createStdioLspTransport } from '@singapore-editor/lsp/stdio'
import url from '../assets/tsrs-lsp.wasm?url'
import { CommandBridge } from './version7/bridge'
import { assertCommandSupport, runCommand } from './version7/command'
import { loadModule } from './version7/module'
import type { ProjectFiles } from './version7/files'

const scope = globalThis as unknown as DedicatedWorkerGlobalScope
// Closing the transport ends stdin. The command then returns or traps and
// exited reports the original transport error before the worker goes away.
const stdio = createStdioLspTransport({ stop: () => {} })
const bridge = new CommandBridge({
  send: (message) => stdio.transport.send(message),
  post: (message) => scope.postMessage(message),
  start: (files, cwd) => void start(files, cwd).catch((error: unknown) => stdio.exited(error)),
})

stdio.transport.subscribe((message) => bridge.answer(message))
stdio.transport.onDidClose((error) => {
  if (!bridge.exiting) scope.reportError(error)
  scope.close()
})
scope.onmessage = (event: MessageEvent<unknown>) => bridge.receive(event.data)

async function start(files: ProjectFiles, cwd: string) {
  assertCommandSupport()
  const module = await loadModule(url)
  const errors = new TextDecoder()
  let detail = ''
  const status = await runCommand(module, {
    files: files.fs,
    cwd,
    stdin: stdio.stdin,
    stdout: stdio.stdout,
    stderr: (bytes) => {
      detail = errors.decode(bytes, { stream: true }).trim()
    },
  })
  stdio.exited(new Error(detail || `TypeScript 7 exited with status ${status}.`))
}
