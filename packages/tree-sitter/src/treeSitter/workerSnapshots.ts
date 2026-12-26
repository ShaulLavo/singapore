import {
  type ProjectedDocument,
  type ParsedDocument,
  nextSnapshotUse,
  appendItems,
} from './parsedDocument'
import type { TreeSitterLanguageId } from './types'
import { getMarkdownSnapshot, disposeLayer } from './workerMarkdown'
import { ensureLayerRangeIndex } from './scopeCompatSweep'

const projectedDocuments = new Map<string, Map<number, ProjectedDocument>>()

let projectionCleanupVisits = 0

type DocumentCache = {
  readonly documentId: string
  readonly snapshots: ParsedDocument[]
}

const MAX_RETAINED_SNAPSHOTS = 6

const MAX_RETAINED_SOURCE_UNITS = 8_000_000

const documentCaches = new Map<string, DocumentCache>()

export const projectionEntries = (runtimeSessionId: string): Map<number, ProjectedDocument> =>
  projectedDocuments.get(runtimeSessionId) ?? new Map()

export const isCachedSnapshot = (documentId: string, snapshot: ParsedDocument): boolean =>
  documentCaches.get(documentId)?.snapshots.includes(snapshot) ?? false

export const dropCachedDocument = (documentId: string, snapshot: ParsedDocument): void => {
  const cache = documentCaches.get(documentId)
  if (!cache) return

  const index = cache.snapshots.indexOf(snapshot)
  if (index === -1) return

  cache.snapshots.splice(index, 1)
  disposeCachedSnapshot(snapshot)
}

export const disposeProjectedSnapshot = (snapshot: ParsedDocument): void => {
  snapshot.markdown?.dispose()
  disposeCachedSnapshot(snapshot)
}

export const retainProjectedDocument = (entry: ProjectedDocument): void => {
  ensureLayerRangeIndex(entry.document)
  const existing = entry.entries.get(entry.document.snapshotVersion)
  if (existing) releaseProjectedDocument(existing)
  entry.entries.set(entry.document.snapshotVersion, entry)
  // oxlint-disable-next-line eslint-js/no-restricted-syntax -- only documents with projections carry the set; it is cleared when the last one goes
  const dependencies = (entry.base.projections ??= new Set())
  dependencies.add(entry)
  projectedDocuments.set(entry.runtimeSessionId, entry.entries)
  evictProjectedDocuments(entry.entries)
}

const releaseProjectedDocument = (entry: ProjectedDocument): void => {
  entry.entries.delete(entry.document.snapshotVersion)
  entry.base.projections!.delete(entry)
  if (entry.base.projections!.size === 0) entry.base.projections = undefined
  if (entry.entries.size === 0) projectedDocuments.delete(entry.runtimeSessionId)
  disposeProjectedSnapshot(entry.document)
}

const evictProjectedDocuments = (entries: Map<number, ProjectedDocument>): void => {
  const units = () =>
    Array.from(entries.values()).reduce((sum, entry) => sum + entry.document.size, 0)
  while (
    entries.size > MAX_RETAINED_SNAPSHOTS ||
    (entries.size > 1 && units() > MAX_RETAINED_SOURCE_UNITS)
  ) {
    const oldest = entries.entries().next().value
    if (!oldest) return
    releaseProjectedDocument(oldest[1])
  }
}

export const dropSnapshotProjections = (snapshot: ParsedDocument): void => {
  if (!snapshot.projections) return
  for (const entry of snapshot.projections) {
    projectionCleanupVisits++
    releaseProjectedDocument(entry)
  }
}

export const replaceCachedDocument = (documentId: string, snapshot: ParsedDocument): void => {
  ensureLayerRangeIndex(snapshot)
  const cache = ensureDocumentCache(documentId)
  if (snapshot.markdown) {
    for (const old of cache.snapshots) disposeCachedSnapshot(old)
    cache.snapshots.length = 0
  }
  const existingIndex = cache.snapshots.findIndex(
    (item) => item.snapshotVersion === snapshot.snapshotVersion,
  )

  if (existingIndex !== -1) {
    const existing = cache.snapshots.splice(existingIndex, 1, snapshot)[0]
    if (existing) disposeCachedSnapshot(existing)
  } else {
    cache.snapshots.push(snapshot)
  }

  evictCachedSnapshots(cache)
}

const ensureDocumentCache = (documentId: string): DocumentCache => {
  const existing = documentCaches.get(documentId)
  if (existing) return existing

  const cache = { documentId, snapshots: [] }
  documentCaches.set(documentId, cache)
  return cache
}

export const cachedDocumentForVersion = (
  documentId: string,
  languageId: TreeSitterLanguageId,
  snapshotVersion: number,
): ParsedDocument | null => {
  const cache = documentCaches.get(documentId)
  if (!cache) return null

  const snapshot = cache.snapshots.find((item) => {
    return item.languageId === languageId && item.snapshotVersion === snapshotVersion
  })
  if (!snapshot || !snapshot.source.read.isValid()) return null
  if (snapshot.markdown && getMarkdownSnapshot(documentId)?.snapshotVersion !== snapshotVersion)
    return null

  snapshot.lastUsed = nextSnapshotUse()
  return snapshot
}

const evictCachedSnapshots = (cache: DocumentCache): void => {
  cache.snapshots.sort((left, right) => right.snapshotVersion - left.snapshotVersion)

  while (cache.snapshots.length > MAX_RETAINED_SNAPSHOTS) {
    disposeOldestRetainedSnapshot(cache.snapshots)
  }

  while (retainedSourceUnits(cache.snapshots) > MAX_RETAINED_SOURCE_UNITS) {
    if (cache.snapshots.length <= 2) return
    disposeOldestRetainedSnapshot(cache.snapshots)
  }
}

const disposeOldestRetainedSnapshot = (snapshots: ParsedDocument[]): void => {
  let oldestIndex = Math.min(2, snapshots.length - 1)

  for (let index = oldestIndex + 1; index < snapshots.length; index++) {
    if (snapshots[index]!.lastUsed >= snapshots[oldestIndex]!.lastUsed) continue
    oldestIndex = index
  }

  const [oldest] = snapshots.splice(oldestIndex, 1)
  if (oldest) disposeCachedSnapshot(oldest)
}

const retainedSourceUnits = (snapshots: readonly ParsedDocument[]): number =>
  snapshots.reduce((sum, snapshot) => sum + snapshot.size, 0)

export const disposeCachedSnapshot = (snapshot: ParsedDocument): void => {
  dropSnapshotProjections(snapshot)
  snapshot.mergeUnitTree?.delete()
  for (const layer of snapshot.layers) disposeLayer(layer)
  snapshot.source.dispose()
}

export const detachCachedSnapshots = (runtimeSessionId: string): readonly ParsedDocument[] => {
  const cache = documentCaches.get(runtimeSessionId)
  if (!cache) return []

  documentCaches.delete(runtimeSessionId)
  projectedDocuments.delete(runtimeSessionId)
  return cache.snapshots
}

export const disposeAllCachedSnapshots = (): void => {
  for (const cache of documentCaches.values()) {
    for (const snapshot of cache.snapshots) disposeCachedSnapshot(snapshot)
  }
  documentCaches.clear()
  projectedDocuments.clear()
}

export const inspectCachedSnapshots = () => ({
  projectionCleanupVisits,
  documents: Array.from(documentCaches, ([runtimeSessionId, cache]) => ({
    runtimeSessionId,
    snapshots: cache.snapshots.concat(
      Array.from(
        projectedDocuments.get(runtimeSessionId)?.values() ?? [],
        (entry) => entry.document,
      ),
    ),
  })),
})

export const disposeCachedSnapshotsForLanguage = (languageId: TreeSitterLanguageId): void => {
  for (const cache of documentCaches.values()) {
    disposeCachedSnapshotsMatchingLanguage(cache, languageId)
  }
}

const disposeCachedSnapshotsMatchingLanguage = (
  cache: DocumentCache,
  languageId: TreeSitterLanguageId,
): void => {
  const retained: ParsedDocument[] = []

  for (const snapshot of cache.snapshots) {
    if (!snapshotUsesLanguage(snapshot, languageId)) {
      retained.push(snapshot)
      continue
    }

    disposeCachedSnapshot(snapshot)
  }

  cache.snapshots.length = 0
  appendItems(cache.snapshots, retained)
}

export const snapshotUsesLanguage = (
  snapshot: ParsedDocument,
  languageId: TreeSitterLanguageId,
): boolean =>
  snapshot.languageId === languageId ||
  snapshot.layers.some((layer) => layer.languageId === languageId)

export const detachCachedSnapshot = (documentId: string, snapshot: ParsedDocument): boolean => {
  const cache = documentCaches.get(documentId)
  if (!cache) return false
  const index = cache.snapshots.indexOf(snapshot)
  if (index === -1) return false
  cache.snapshots.splice(index, 1)
  return true
}
