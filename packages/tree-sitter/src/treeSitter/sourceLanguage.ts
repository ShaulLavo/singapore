import type { TreeSitterLanguageId, TreeSitterLanguageResolver } from './registry'

export type TreeSitterLanguageSource = {
  readonly languageId: string | null
  readonly filename?: string
  readonly documentId?: string
}

export type TreeSitterHighlightLanguageMap = Partial<Record<string, string>>

export type ResolvedTreeSitterSourceLanguage = {
  readonly languageId: TreeSitterLanguageId
  readonly packLanguageId?: string
  readonly fallbackLanguageId?: TreeSitterLanguageId
}

type AliasResolver = Pick<TreeSitterLanguageResolver, 'resolveLanguageAlias'>

const BUILTIN_ALIASES = new Map([
  ['js', 'javascript'],
  ['node', 'javascript'],
  ['ts', 'typescript'],
  ['fs', 'fsharp'],
  ['f#', 'fsharp'],
])

const JSX = { languageId: 'javascript', packLanguageId: 'jsx' }
const TSX = { languageId: 'tsx', packLanguageId: 'tsx' }
const EXPLICIT_DIALECTS = new Map([
  ['jsx', JSX],
  ['javascriptreact', JSX],
  ['tsx', TSX],
  ['typescriptreact', TSX],
])
const FILE_DIALECTS = new Map<
  string,
  {
    readonly extension: string
    readonly resolution: ResolvedTreeSitterSourceLanguage
  }
>([
  ['javascript', { extension: '.jsx', resolution: JSX }],
  ['typescript', { extension: '.tsx', resolution: { ...TSX, fallbackLanguageId: 'typescript' } }],
  [
    'ocaml',
    {
      extension: '.mli',
      resolution: { languageId: 'ocaml-interface', fallbackLanguageId: 'ocaml' },
    },
  ],
  [
    'fsharp',
    {
      extension: '.fsi',
      resolution: { languageId: 'fsharp-signature', fallbackLanguageId: 'fsharp' },
    },
  ],
])

/** Whether a canonical parser also has a filename-selected dialect. */
export function treeSitterLanguageUsesFilename(languageId: TreeSitterLanguageId): boolean {
  return FILE_DIALECTS.has(languageId)
}

/** Resolves the parser and scope pack. An explicit override or dialect takes precedence over the filename. */
export function resolveTreeSitterSourceLanguage(
  source: TreeSitterLanguageSource,
  languages?: TreeSitterHighlightLanguageMap,
  resolver?: AliasResolver,
): ResolvedTreeSitterSourceLanguage | null {
  const requested = source.languageId?.trim()
  if (!requested) return null

  const override =
    languages && Object.hasOwn(languages, requested) ? languages[requested] : undefined
  const label = (override ?? requested).trim().toLowerCase()
  const registered = resolver?.resolveLanguageAlias?.(label)
  const explicitDialect = EXPLICIT_DIALECTS.get(label)
  if (explicitDialect) {
    if (registered && registered !== explicitDialect.languageId) return { languageId: registered }
    return { ...explicitDialect }
  }

  const languageId = registered ?? BUILTIN_ALIASES.get(label) ?? label
  if (override !== undefined) return { languageId }

  const dialect = FILE_DIALECTS.get(languageId)
  if (dialect && dialect.extension === fileExtension(sourcePath(source)))
    return { ...dialect.resolution }
  return { languageId }
}

function sourcePath(source: TreeSitterLanguageSource): string {
  const { filename, documentId } = source
  if (filename !== undefined && !/^[a-z][a-z0-9+.-]*:\/\//i.test(filename)) return filename
  return (filename ?? documentId)?.split(/[?#]/, 1)[0] ?? ''
}

function fileExtension(path: string): string {
  const slashIndex = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const dotIndex = path.lastIndexOf('.')
  return dotIndex > slashIndex ? path.slice(dotIndex).toLowerCase() : ''
}
