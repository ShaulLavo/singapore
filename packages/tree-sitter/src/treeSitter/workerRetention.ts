import type { DocumentWorkerReader } from '@singapore-editor/core/internal/document-worker'
import type { MarkdownDocument } from 'tree-sitter-md'
import type { Parser, Tree, Language, Query } from 'web-tree-sitter'
import type { ParsedDocument } from './parsedDocument'
import type { TreeSitterWorkerRetentionSnapshot } from './types'
import { injectedMarkdownDocument, retainedMarkdownSnapshots } from './workerMarkdown'
import {
  inspectWasmMemory,
  languageRuntimeCounts,
  scopeCompatRetentionCounts,
  settledLanguageRuntimes,
} from './workerLanguageRuntime'
import { inspectSliceHandles, sliceRuntimeCounts } from './workerSliceLanguages'
import { inspectCachedSnapshots } from './workerSnapshots'

type RetentionResources = {
  readonly snapshots: Set<ParsedDocument>
  readonly trees: Set<Tree>
  readonly markdown: Set<MarkdownDocument>
  readonly injectedMarkdown: Set<MarkdownDocument>
}

const inspectSnapshotRetention = (
  snapshot: ParsedDocument,
  resources: RetentionResources,
): TreeSitterWorkerRetentionSnapshot['documents'][number]['snapshots'][number] => {
  resources.snapshots.add(snapshot)
  const trees = new Set<Tree>()
  if (snapshot.mergeUnitTree) {
    trees.add(snapshot.mergeUnitTree)
    resources.trees.add(snapshot.mergeUnitTree)
  }
  const markdown = new Set<MarkdownDocument>()
  if (snapshot.markdown) markdown.add(snapshot.markdown)
  for (const layer of snapshot.layers) {
    trees.add(layer.tree)
    resources.trees.add(layer.tree)
    const injected = injectedMarkdownDocument(layer.tree)
    if (!injected) continue
    markdown.add(injected)
    resources.injectedMarkdown.add(injected)
  }
  for (const document of markdown) resources.markdown.add(document)
  return {
    snapshotVersion: snapshot.snapshotVersion,
    languageId: snapshot.languageId,
    sourceUnits: snapshot.source.length,
    layerCount: snapshot.layers.length,
    treeCount: trees.size,
    markdownDocumentCount: markdown.size,
  }
}

const inspectSourceRetention = (
  sourceReader: DocumentWorkerReader,
): TreeSitterWorkerRetentionSnapshot['source'] => {
  const retention = sourceReader.inspect()
  return {
    documentCount: retention.documents,
    readCount: retention.reads,
    pinCount: retention.pins,
    sourceUnits: retention.sourceUnits,
  }
}

const inspectSharedRetention = async (): Promise<TreeSitterWorkerRetentionSnapshot['shared']> => {
  const runtimes = await settledLanguageRuntimes()
  const parsers = new Set<Parser>()
  const languages = new Set<Language>()
  const queries = new Set<Query>()
  for (const runtime of runtimes) {
    parsers.add(runtime.parser)
    languages.add(runtime.language)
    if (runtime.highlightQuery) queries.add(runtime.highlightQuery)
    if (runtime.foldQuery) queries.add(runtime.foldQuery)
    if (runtime.injectionQuery) queries.add(runtime.injectionQuery)
    if (runtime.mergeUnitQuery) queries.add(runtime.mergeUnitQuery)
  }
  await inspectSliceHandles(languages, queries)
  const wasmMemory = await inspectWasmMemory()
  return {
    ...languageRuntimeCounts(),
    wasmMemory,
    runtimeCount: runtimes.size,
    parserCount: parsers.size,
    languageCount: languages.size,
    queryCount: queries.size,
    ...sliceRuntimeCounts(),
    runtimes: Array.from(runtimes, (runtime) => ({
      languageId: runtime.descriptor.id,
      highlightQueryCount: Number(runtime.highlightQuery !== null),
      foldQueryCount: Number(runtime.foldQuery !== null),
      injectionQueryCount: Number(runtime.injectionQuery !== null),
      mergeUnitQueryCount: Number(runtime.mergeUnitQuery !== null),
    })),
  }
}

export const inspectRetention = async (
  sourceReader: DocumentWorkerReader,
  bootstrapDocuments: ReadonlyMap<string, { readonly preview: ParsedDocument | null }>,
): Promise<{
  readonly retention: TreeSitterWorkerRetentionSnapshot
}> => {
  const shared = await inspectSharedRetention()
  const resources: RetentionResources = {
    snapshots: new Set(),
    trees: new Set(),
    markdown: new Set(),
    injectedMarkdown: new Set(),
  }
  let markdownDocumentEntries = 0
  for (const { document } of retainedMarkdownSnapshots()) {
    resources.markdown.add(document)
    markdownDocumentEntries++
  }
  const { documents: cachedDocuments, projectionCleanupVisits } = inspectCachedSnapshots()
  const documents = cachedDocuments.map(({ runtimeSessionId, snapshots }) => ({
    runtimeSessionId,
    snapshots: snapshots.map((snapshot) => inspectSnapshotRetention(snapshot, resources)),
  }))
  const previews = Array.from(bootstrapDocuments, ([runtimeSessionId, staged]) => ({
    runtimeSessionId,
    snapshots: staged.preview ? [inspectSnapshotRetention(staged.preview, resources)] : [],
  }))
  const unmeasuredWasm: readonly 'wasm-committed'[] =
    shared.wasmMemory.kind === 'uninitialized' ? ['wasm-committed'] : []
  const unmeasuredBytes: TreeSitterWorkerRetentionSnapshot['unmeasuredBytes'] = [
    'javascript-objects',
    'source-strings',
    'grammars-parsers-queries',
    'trees',
    'markdown-documents',
    'worker-heap',
  ]
  return {
    retention: {
      documentCount: new Set(
        cachedDocuments
          .map(({ runtimeSessionId }) => runtimeSessionId)
          .concat(Array.from(bootstrapDocuments.keys())),
      ).size,
      snapshotCount: resources.snapshots.size,
      projectionCleanupVisits,
      treeCount: resources.trees.size,
      markdownDocumentEntries,
      markdownDocumentCount: resources.markdown.size,
      injectedMarkdownDocumentCount: resources.injectedMarkdown.size,
      documents: documents.concat(previews),
      highlight: scopeCompatRetentionCounts(),
      source: inspectSourceRetention(sourceReader),
      shared,
      unmeasuredResources: ['markdown-parser-language-query-handles', 'markdown-tree-handles'],
      unmeasuredBytes: unmeasuredBytes.concat(unmeasuredWasm, ['wasm-allocator-live']),
    },
  }
}
