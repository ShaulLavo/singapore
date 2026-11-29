import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'
import { JAVASCRIPT_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/javascript'
import { TSX_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/tsx'
import { TYPESCRIPT_TREE_SITTER_LANGUAGE } from '@singapore-editor/tree-sitter-languages/typescript'
import { TREE_SITTER_LANGUAGE_METADATA } from '@singapore-editor/tree-sitter-languages/metadata'
import type {
  TreeSitterLanguageAssets,
  TreeSitterLanguageContribution,
} from '@singapore-editor/tree-sitter'
import { Language, Parser, Query } from 'web-tree-sitter'
import runtimeWasm from 'web-tree-sitter/web-tree-sitter.wasm?url'
import { NATIVE_FIXTURES } from './native'

const samples = new Map(NATIVE_FIXTURES.map((fixture) => [fixture.id, fixture.text]))
samples.set('mdx', '# Title\n\n<Note value={1}>Hello</Note>\n')
samples.set('jsdoc', '/** @param {string} name greeting */')
samples.set('regex', '(?<name>[a-z]+)')

async function qualifyAssets(
  id: string,
  assets: TreeSitterLanguageAssets,
  source = samples.get(id),
): Promise<number> {
  if (!source) throw new Error(`Missing packed grammar sample: ${id}`)
  const language = await Language.load(assets.wasmUrl)
  const parser = new Parser().setLanguage(language)
  const tree = parser.parse(source)
  if (!tree) throw new Error(`Packed grammar did not parse: ${id}`)
  try {
    if (tree.rootNode.hasError) throw new Error(`Packed grammar parse has errors: ${id}`)
    return qualifyQueries(language, tree.rootNode, assets, id)
  } finally {
    tree.delete()
    parser.delete()
  }
}

function qualifyQueries(
  language: Language,
  node: Parameters<Query['captures']>[0],
  assets: TreeSitterLanguageAssets,
  id: string,
): number {
  let queries = 0
  for (const kind of [
    'highlightQuerySource',
    'foldQuerySource',
    'injectionQuerySource',
    'mergeUnitQuerySource',
  ] as const) {
    const querySource = assets[kind]
    if (!querySource) continue
    qualifyQuery(language, node, querySource, kind, id)
    queries += 1
  }
  return queries
}

function qualifyQuery(
  language: Language,
  node: Parameters<Query['captures']>[0],
  source: string,
  kind: string,
  id: string,
): void {
  const query = new Query(language, source)
  try {
    const captures = query.captures(node)
    if (kind === 'highlightQuerySource' && captures.length === 0)
      throw new Error(`Packed highlight query has no captures: ${id}`)
  } finally {
    query.delete()
  }
}

async function qualifyContribution(
  contribution: TreeSitterLanguageContribution,
  source?: string,
): Promise<number> {
  const assets = contribution.load ? await contribution.load() : contribution
  return qualifyAssets(contribution.id, assets, source)
}

async function qualify() {
  const ids = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.map((item) => item.id)
  if (ids.join('\0') !== TREE_SITTER_LANGUAGE_METADATA.map((item) => item.id).join('\0'))
    throw new Error('Packed catalog and metadata differ')
  await Parser.init({ locateFile: () => runtimeWasm })
  let queries = 0
  for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS)
    queries += await qualifyContribution(contribution)
  queries += await qualifyContribution(
    JAVASCRIPT_TREE_SITTER_LANGUAGE,
    'const node = <div>Hello</div>;',
  )
  queries += await qualifyContribution(TYPESCRIPT_TREE_SITTER_LANGUAGE)
  queries += await qualifyContribution(TSX_TREE_SITTER_LANGUAGE)
  return { catalog: ids, simpleVariants: 3, queries }
}

qualify().then(
  (result) => postMessage({ passed: true, result }),
  (error: unknown) =>
    postMessage({
      passed: false,
      detail: error instanceof Error ? (error.stack ?? error.message) : String(error),
    }),
)
