# @singapore-editor/typescript-lsp

TypeScript and JavaScript language services in a browser worker for the Singapore editor.

Part of [Singapore](https://singapore.shaulavo.dev/). A code editor for the browser that keeps every version.

## Install

```sh
npm install @singapore-editor/dom @singapore-editor/typescript-lsp
```

## Usage

```ts
import { Editor } from '@singapore-editor/dom'
import { createTypeScriptLspPlugin } from '@singapore-editor/typescript-lsp'

const host = document.createElement('div')
host.style.height = '400px'
document.body.append(host)

const typescript = createTypeScriptLspPlugin()
const editor = new Editor(host, {
  plugins: [typescript],
})

typescript.setWorkspaceFiles([
  { path: '/src/math.ts', text: 'export const add = (a: number, b: number) => a + b\n' },
])

editor.openDocument({
  documentUri: 'file:///src/main.ts',
  text: "import { add } from './math'\n\nadd(1, '2')\n",
  languageId: 'typescript',
})
```

Supply each project's `tsconfig.json` or `jsconfig.json` alongside its sources, including any
configuration files it extends. The worker uses the nearest matching project and prefers
`tsconfig.json` when both match in one directory. TypeScript applies its usual rules for
`files`, `include` and `exclude`. An excluded file can still enter a project through an import.

## API highlights

- `createTypeScriptLspPlugin()` connects the worker language service.
- In the checkout, use `typescriptLsp({ uri })` in a plugin list. The URI is a fallback for plain text. A document's `documentUri` takes precedence unless you supply a custom `documentSync.uriForDocument` resolver.
- Recreating equivalent compiler options or changing a diagnostics listener keeps the same worker. Changing compiler settings starts a new connection. Supply a `TypeScriptLspWorkspace` to share files across views.
- `setWorkspaceFiles()` supplies imported files.
- `upsertWorkspaceFiles()` updates those files.

[Generated API reference](https://singapore.shaulavo.dev/docs/reference/api/typescript-lsp/overview/)

## In the Singapore family

`@singapore-editor/dom` owns the editor view. Add this plugin for TypeScript and JavaScript language features.
Use a bundler that serves the package worker and data assets. See the [hosting guide](https://singapore.shaulavo.dev/docs/guides/bundling/).

[Singapore README](https://github.com/ShaulLavo/singapore/blob/main/README.md) · [Documentation](https://singapore.shaulavo.dev/docs/start-here/introduction/)

## License

MIT. [License](https://github.com/ShaulLavo/singapore/blob/main/LICENSE)
