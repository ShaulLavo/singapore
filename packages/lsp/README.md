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

[Language server guide](https://singapore.shaulavo.dev/docs/guides/lsp/) · [API reference](https://singapore.shaulavo.dev/docs/reference/api/lsp/overview/)
