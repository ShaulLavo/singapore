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
configuration files it extends. TypeScript 6 uses the nearest matching project and prefers
`tsconfig.json` when both match in one directory. TypeScript applies its usual rules for
`files`, `include` and `exclude`. An excluded file can still enter a project through an import.

## Choose a version

TypeScript 7 uses [ts-rust](https://github.com/ShaulLavo/ts-rust/releases/tag/wasm-lsp-v0.1.2) by default.
Select TypeScript 6 for cross-project renames, missing code actions or a custom library loader.

```ts
import { createTypeScriptLspPlugin } from '@singapore-editor/typescript-lsp'

export const typescript = createTypeScriptLspPlugin({ version: 6, uri: 'file:///src/main.ts' })
```

For TypeScript 7, set `engine` to `'ts-rust'` or `'tsrs'`. Each connection loads only the
selected worker and its compiler. Serve the worker assets beside the JavaScript bundle and
serve Wasm files as `application/wasm` for streaming compilation. To switch, dispose the
connection and create a plugin with the new selection. Each pool key belongs to one version
and engine. A custom worker factory receives the major version. A socket route connects to
the server you supply.

- **ts-rust** runs one persistent compiler in the worker. It accepts edits to open files
  and does not require WebAssembly JavaScript Promise Integration (JSPI).
- **[tsrs](https://github.com/ShaulLavo/tsrs/releases/tag/wasi-lsp-v0.1.7)** runs a WASI
  language server. It needs [JSPI](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Suspending)
  and reports a startup error through `onError` if the browser lacks it. Verify the vendored
  module with `sha256sum -c tsrs-lsp.wasm.sha256` inside `packages/typescript-lsp/assets`.

Both TypeScript 7 engines read compiler options from project files and use an embedded standard
library. Choose 6 for `compilerOptions`, `diagnosticDelayMs` or another library source.

**Known gaps in 7.** References and Rename can miss callers in a sibling project or linked
package. When two configs resolve the same import differently, Rename can change the wrong
symbol. Some spelling fixes and Extract refactorings are missing. The ts-rust worker lacks
auto-import completions. If JSX tags rely on an ambient declaration, include that file and
the JSX source in a project with a `jsx` compiler option. With tsrs, an excluded file may
still report errors and a stricter child project may need to open before its errors appear.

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

MIT. See the [third-party notices](https://github.com/ShaulLavo/singapore/blob/main/packages/typescript-lsp/THIRD_PARTY_NOTICES) for the bundled language server and its dependencies. [License](https://github.com/ShaulLavo/singapore/blob/main/LICENSE)
