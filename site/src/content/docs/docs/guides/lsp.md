# Language servers

Connect a language server for diagnostics, completion, hover and the features it supports. Syntax highlighting is a separate plugin.

## 1. Connect a WebSocket server

You need a server endpoint that carries LSP JSON-RPC messages. The example assumes your application hosts that endpoint at the shown local URL.

```sh
npm install @singapore-editor/dom @singapore-editor/lsp
```

```ts
import { Editor } from '@singapore-editor/dom'
import { createLanguageServerPlugin } from '@singapore-editor/lsp/editor'

const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, {
  plugins: [
    createLanguageServerPlugin({
      uri: 'file:///project/main.ts',
      webSocketRoute: 'ws://localhost:3001/lsp',
      rootUri: 'file:///project',
    }),
  ],
})
editor.setText('const value: number = "one"\n', { languageId: 'typescript' })
```

The plugin sends `uri` to the server. If one editor opens several files, pass `documentUri` in each `openDocument` or `attachSession` call instead. Use a secure WebSocket endpoint when serving the application over HTTPS.

## 2. Handle host actions

Use `onOpenDefinition` and `onOpenReferences` to open files in your application. Use `onApplyWorkspaceEdit` for edits spanning files. The server's capabilities determine which features are available. The plugin can expose diagnostics, completion, hover, signature help, definition, references, rename, code actions, formatting and document highlights.

## 3. Run TypeScript in a worker

`@singapore-editor/typescript-lsp` runs TypeScript 7 by default. Its worker loads a WebAssembly module with the standard library built in. Pass the other virtual files so imports resolve.

The default engine is `ts-rust`. To use the WASI server, choose `engine: 'tsrs'`. Only tsrs needs WebAssembly JavaScript Promise Integration (JSPI). If the browser lacks JSPI, `onError` receives the startup error. To run TypeScript 6, create the plugin with `version: 6` and omit `engine`.

Add an element with `id="status"` and `role="status"` next to the editor to show startup errors.

```ts
import { Editor } from '@singapore-editor/dom'
import { createTypeScriptLspPlugin } from '@singapore-editor/typescript-lsp'

const status = document.querySelector<HTMLElement>('#status')!
const typescript = createTypeScriptLspPlugin({
  onError(error) {
    status.textContent = error instanceof Error ? error.message : String(error)
  },
})
typescript.setWorkspaceFiles([{ path: '/src/math.ts', text: 'export const answer = 42\n' }])
const editor = new Editor(document.querySelector<HTMLElement>('#editor')!, {
  plugins: [typescript],
})
editor.openDocument({
  documentUri: 'file:///src/main.ts',
  text: "import { answer } from './math'\nconsole.log(answer)\n",
  languageId: 'typescript',
})
```

Use `upsertWorkspaceFiles` and `deleteWorkspaceFiles` to update the project. Supply declarations for external imports and include the project's `tsconfig.json` or `jsconfig.json` with its sources.

Choose TypeScript 6 for `compilerOptions`, `diagnosticDelayMs`, CDN or host libraries, preferred spelling fixes and extract refactors. Use 6 for renames across projects, where 7 can miss callers.

## 4. Connect a server process over its standard streams

A server that speaks LSP on stdin and stdout needs a host that holds the process. `createStdioLspTransport` adds and removes the `Content-Length` framing and gives you three things to wire to that process.

```ts
import { pathToFileUri } from '@singapore-editor/lsp'
import { createLanguageServerAdapterPlugin } from '@singapore-editor/lsp/editor'
import { createStdioLspTransport } from '@singapore-editor/lsp/stdio'

type ServerProcess = { kill(): void; exited: Promise<Error> }
declare function startServer(
  stdin: ReadableStream<Uint8Array>,
  onStdout: (bytes: Uint8Array) => void,
): ServerProcess

function connectServer() {
  const stdio = createStdioLspTransport({ stop: () => server.kill() })
  const server = startServer(stdio.stdin, stdio.stdout)
  void server.exited.then(stdio.exited)
  return stdio.transport
}

const plugin = createLanguageServerAdapterPlugin({
  name: 'typescript',
  rootUri: pathToFileUri('/project'),
  createTransport: connectServer,
  reconnect: { delaysMs: [250, 1000, 4000] },
  uri: pathToFileUri('/project/main.ts'),
})
```

`startServer` is yours. It pipes `stdin` into the process and calls `onStdout` with each chunk the process writes.

- Always call `exited` once the process and everything it started are gone, with the reason it ended, even after the connection was closed. The connection learns of a failed or exited server then, and it waits for that call before it starts a replacement, so two servers never run side by side. The new server receives `initialize` and every open document.
- `stop` is called at most once: when the connection is disposed, when the server writes bytes that are not a frame, sends a message over `maxMessageBytes`, stops reading its stdin until `maxPendingStdinBytes` are waiting, or closes its stdin. It may return a promise. A throw is reported as the reason for the loss. A rejection is reported only if it has settled by the time you call `exited`.
- Keep handing over stdout until the process is gone. Output written after the server closed its stdin is still delivered, and output that ends partway through a message is reported as an `LspFramingError` whose `cause` is your reason.
- A connection pool waits the same way: after a connection is evicted or gives up, the next one for its key starts only once the old server is gone.
- `createTransport` receives a `PortableAbortSignal` that aborts if the connection closes while the factory is still running. Because the factory may already own a server process, the next start for that key waits for it to settle. If your factory is async, cancel startup on abort and settle. A factory that ignores the signal and never settles blocks later starts for its key. The built-in WebSocket factory closes an unopened socket when the signal aborts.
- Keep the server's stderr away from `stdout`. A stray log line there is a protocol failure, reported as an `LspFramingError` that quotes it.

`pathToFileUri` and `fileUriToPath` map absolute POSIX paths to `file:` URIs without changing the path spelling. The file tree resolves `..` segments. Open a definition in another file from `onOpenDefinition` with `fileUriToPath(target.uri)`.

## If it doesn't work

### Completion and hover are absent

Check the connection status and server capabilities. Inspect worker or WebSocket failures. Confirm that the document language and URI match what the server expects.

### Imports are unresolved in the TypeScript worker

Add the referenced virtual files and declarations, using consistent paths. The worker sees the open document and files you supply.

Continue with the TypeScript playground and the generated `lsp` and `typescript-lsp` reference groups.
