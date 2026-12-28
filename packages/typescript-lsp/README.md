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

TypeScript 7 is the default. It requires [WebAssembly JavaScript Promise Integration](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Suspending). Choose TypeScript 6 for browsers without JSPI.

```ts
import { createTypeScriptLspPlugin } from '@singapore-editor/typescript-lsp'

export const typescript = createTypeScriptLspPlugin({ version: 6, uri: 'file:///src/main.ts' })
```

The package includes both workers. Starting a built-in worker fetches only its own compiler and libraries. Serve the worker assets beside the JavaScript bundle. For TypeScript 7, serve the Wasm file with the `application/wasm` content type for streaming compilation. A browser without JSPI reports an error through `onError`. To switch versions, dispose the previous connection and create a new plugin with the version you want.

Use 6 to find references or rename symbols across projects. Version 7 can miss callers in a closed project or linked package. When two configs resolve the same import differently, it can change the wrong symbol. Some spelling fixes and Extract refactorings are unavailable in 7. You may also see errors from excluded files or miss errors in a stricter child project until you open it.

Version 7 reads compiler options from project files and uses its embedded standard library. Choose 6 if you need `compilerOptions`, `diagnosticDelayMs` or a custom library loader. A custom worker factory receives the selected major. A socket route connects to the server you supply.

The 7 worker runs [the WASI language server](https://github.com/ShaulLavo/tsrs/releases/tag/wasi-lsp-v0.1.5) built from [ffbac460](https://github.com/ShaulLavo/tsrs/commit/ffbac460d584c7c60cd84f5e89d062f6404a6b91). To verify the vendored module in the source checkout, run `sha256sum -c tsrs-lsp.wasm.sha256` inside `packages/typescript-lsp/assets`.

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
