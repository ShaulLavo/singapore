# @singapore-editor/lsp

Language Server Protocol client, runtime transports, and editor integration for Singapore.

## Install

```sh
npm install @singapore-editor/lsp
```

## Usage

Connect to a language server that accepts LSP messages over WebSocket.

```ts
import { LspClient } from '@singapore-editor/lsp'
import { createWebSocketLspTransport } from '@singapore-editor/lsp/websocket'

const client = new LspClient({ rootUri: 'file:///project' })
const transport = await createWebSocketLspTransport('ws://localhost:3001/lsp')
await client.connect(transport)
```

Use `./worker` for workers and `./stdio` for process streams. Use `./editor` to mount completion, diagnostics, and navigation on an editor. Give the plugin a `uri` or pass `documentUri` when opening a document.

## Request timeouts

`LspClient` waits three seconds for a response by default. Set `timeoutMs` on the client or override it for one call with `client.request(method, params, { timeoutMs })`. The timer starts when the client sends the request.

If the deadline passes, the request rejects with `LspRequestTimeoutError` from `@singapore-editor/lsp`. Its `method` identifies the request that expired, including `initialize` if the handshake timed out.

After the client sends a request, aborting it rejects the promise with `LspRequestCancelledError`. An abort while the client is still reading the document can instead return the signal’s reason. During a session, the client asks the server to stop work on cancelled or expired requests with `$/cancelRequest` and ignores late replies. Other requests can still finish.

[Language server guide](https://singapore.shaulavo.dev/docs/guides/lsp/) · [API reference](https://singapore.shaulavo.dev/docs/reference/api/lsp/overview/)
