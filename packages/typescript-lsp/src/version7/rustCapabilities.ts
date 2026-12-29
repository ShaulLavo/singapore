import { SEMANTIC_TOKEN_MODIFIERS } from '@singapore-editor/lsp'
import type * as lsp from 'vscode-languageserver-protocol'
import { version } from 'ts-rust-wasm/package.json'

const INCREMENTAL = 2
// The direct service uses the compiler's token order filtered by the client's vocabulary.
const types = [
  'namespace',
  'class',
  'enum',
  'interface',
  'struct',
  'typeParameter',
  'type',
  'parameter',
  'variable',
  'property',
  'enumMember',
  'decorator',
  'event',
  'function',
  'method',
  'macro',
  'label',
  'comment',
  'string',
  'keyword',
  'number',
  'regexp',
  'operator',
]
const modifiers = SEMANTIC_TOKEN_MODIFIERS.concat('local')

export function initializeRust(client: lsp.ClientCapabilities): lsp.InitializeResult {
  const tokens = client.textDocument?.semanticTokens
  const legend = {
    tokenTypes: types.filter((type) => tokens?.tokenTypes.includes(type)),
    tokenModifiers: modifiers.filter((modifier) => tokens?.tokenModifiers.includes(modifier)),
  }
  return {
    serverInfo: { name: 'typescript', version },
    capabilities: {
      textDocumentSync: { openClose: true, change: INCREMENTAL },
      diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
      hoverProvider: true,
      completionProvider: {
        resolveProvider: true,
        triggerCharacters: ['.', '"', "'", '/', '@', '<', '#'],
      },
      signatureHelpProvider: { triggerCharacters: ['(', ',', '<'], retriggerCharacters: [')'] },
      definitionProvider: true,
      referencesProvider: true,
      implementationProvider: true,
      typeDefinitionProvider: true,
      documentHighlightProvider: true,
      documentSymbolProvider: true,
      workspaceSymbolProvider: true,
      codeActionProvider: true,
      documentFormattingProvider: true,
      documentRangeFormattingProvider: true,
      documentOnTypeFormattingProvider: {
        firstTriggerCharacter: ';',
        moreTriggerCharacter: ['}', '\n'],
      },
      renameProvider: { prepareProvider: true },
      semanticTokensProvider: tokens && { legend, full: true, range: true },
    },
  }
}
