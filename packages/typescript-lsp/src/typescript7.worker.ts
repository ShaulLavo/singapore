import { createStdioLspTransport } from '@singapore-editor/lsp/stdio'
import url from '../assets/tsrs-lsp.wasm?url'
import { CommandBridge } from './version7/bridge'
import { assertCommandSupport, runCommand } from './version7/command'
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
  const response = await fetch(url)
  if (!response.ok) throw new Error(`TypeScript 7 failed to load (HTTP ${response.status}).`)
  const module =
    response.headers.get('Content-Type') === 'application/wasm'
      ? await WebAssembly.compileStreaming(response)
      : await WebAssembly.compile(await response.arrayBuffer())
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
