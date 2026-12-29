import { createLanguageService } from 'ts-rust-wasm/core'
import url from 'ts-rust-wasm/ts_rust.wasm?url'
import { loadModule } from './version7/module'
import { RustSession } from './version7/rustSession'

const scope = globalThis as unknown as DedicatedWorkerGlobalScope
const session = new RustSession({
  create: async (options) => createLanguageService(await loadModule(url), options),
  post: (message) => scope.postMessage(message),
  fatal(error) {
    scope.reportError(error)
    scope.close()
  },
  close: () => scope.close(),
})
scope.onmessage = (event: MessageEvent<unknown>) => void session.receive(event.data)
