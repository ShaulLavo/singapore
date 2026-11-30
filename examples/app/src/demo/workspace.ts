import type { FileSystemAdapter, IndexedTreeSnapshot, Subscribable } from '@shaulavo/workbench/core'

export type DemoFileKind = 'code' | 'markdown' | 'diff' | 'composer' | 'large' | 'collab'

export type DemoFileMeta = {
  readonly path: string
  readonly kind: DemoFileKind
  readonly badge: string
  readonly languageId: string
  readonly description: string
  readonly initialText?: string
  readonly diffOriginal?: string
}

export const LARGE_FILE_PATH = 'bench/100k-lines.ts'
export const LARGE_FILE_LINE_COUNT = 100_000

const PIECE_TABLE_TS = `/**
 * Immutable piece-table snapshot primitives backing Singapore's document model.
 * Hover any symbol or Cmd/Ctrl+Click from App.tsx to jump straight here.
 */
export type PieceOrigin = 'original' | 'added'

export interface PieceNode {
  readonly id: string
  readonly origin: PieceOrigin
  readonly offset: number
  readonly length: number
  readonly lineFeeds: number
  readonly height: number
}

export interface PieceTableSnapshot {
  readonly revision: number
  readonly lineCount: number
  readonly byteLength: number
  readonly treeHeight: number
  readonly pieces: readonly PieceNode[]
}

export interface AnchorPosition {
  readonly line: number
  readonly column: number
  readonly pinnedOffset: number
}

/** Creates an immutable root snapshot from an initial source string. */
export function createSnapshot(text: string): PieceTableSnapshot {
  const lineFeeds = countLineFeeds(text)
  const root: PieceNode = {
    id: 'piece-0',
    origin: 'original',
    offset: 0,
    length: text.length,
    lineFeeds,
    height: 1,
  }
  return {
    revision: 1,
    lineCount: lineFeeds + 1,
    byteLength: text.length,
    treeHeight: root.height,
    pieces: [root],
  }
}

/** Inserts text at a UTF-16 offset without mutating earlier snapshots. */
export function insertPiece(
  snapshot: PieceTableSnapshot,
  offset: number,
  text: string,
): PieceTableSnapshot {
  const clamped = Math.max(0, Math.min(offset, snapshot.byteLength))
  const addedFeeds = countLineFeeds(text)
  const inserted: PieceNode = {
    id: \`piece-\${snapshot.revision + 1}\`,
    origin: 'added',
    offset: clamped,
    length: text.length,
    lineFeeds: addedFeeds,
    height: Math.max(1, Math.ceil(Math.log2(snapshot.pieces.length + 2))),
  }
  return {
    revision: snapshot.revision + 1,
    lineCount: snapshot.lineCount + addedFeeds,
    byteLength: snapshot.byteLength + text.length,
    treeHeight: Math.max(snapshot.treeHeight, inserted.height),
    pieces: snapshot.pieces.concat([inserted]),
  }
}

/** Resolves a stable anchor against a newer snapshot revision. */
export function resolveAnchor(
  snapshot: PieceTableSnapshot,
  pinnedOffset: number,
): AnchorPosition {
  const safeOffset = Math.max(0, Math.min(pinnedOffset, snapshot.byteLength))
  const estimatedLine = Math.min(snapshot.lineCount, Math.floor(safeOffset / 42) + 1)
  return {
    line: estimatedLine,
    column: (safeOffset % 42) + 1,
    pinnedOffset: safeOffset,
  }
}

function countLineFeeds(text: string): number {
  let count = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) count += 1
  }
  return count
}
`

const APP_TSX = `import { createSnapshot, insertPiece, resolveAnchor, type PieceTableSnapshot } from './pieceTable'

export interface ViewportMetrics {
  readonly visibleRows: number
  readonly frameBudgetMs: number
  readonly activeHighlights: number
}

export interface WorkspaceProps {
  readonly title: string
  readonly initialSource: string
  readonly metrics: ViewportMetrics
}

// TypeScript LSP runs live in a worker: hover symbols, type "next." for completions,
// or fix the intentional type error below (change '16ms' to 16) to clear the diagnostic.
const TARGET_FRAME_BUDGET_MS: number = '16ms'

/**
 * Formats a concise status summary from an immutable piece-table snapshot.
 * Try Cmd/Ctrl+Click on \`createSnapshot\` or \`insertPiece\` to jump to ./pieceTable.ts.
 */
export function buildSnapshotSummary(source: string, editText: string): {
  readonly snapshot: PieceTableSnapshot
  readonly anchorLine: number
  readonly withinBudget: boolean
} {
  const initial = createSnapshot(source)
  const next = insertPiece(initial, initial.byteLength, editText)
  const anchor = resolveAnchor(next, next.byteLength)

  return {
    snapshot: next,
    anchorLine: anchor.line,
    withinBudget: TARGET_FRAME_BUDGET_MS <= 16.6,
  }
}

export function WorkspaceBanner(props: WorkspaceProps) {
  const summary = buildSnapshotSummary(props.initialSource, '\\n// live edit')
  const { visibleRows, activeHighlights } = props.metrics

  return (
    <section className="workspace-banner" data-within-budget={summary.withinBudget}>
      <header className="workspace-header">
        <strong>{props.title}</strong>
        <span>rev {summary.snapshot.revision}</span>
      </header>
      <dl className="workspace-metrics">
        <dt>Lines</dt>
        <dd>{summary.snapshot.lineCount}</dd>
        <dt>Visible rows</dt>
        <dd>{visibleRows}</dd>
        <dt>CSS highlights</dt>
        <dd>{activeHighlights}</dd>
        <dt>Anchor</dt>
        <dd>L{summary.anchorLine}</dd>
      </dl>
    </section>
  )
}
`

const STYLES_CSS = `/* Singapore editor tokens synced to the active VS Code theme */
:root {
  --surface-canvas: #0d1117;
  --surface-chrome: #161b22;
  --ink-primary: #e6edf3;
  --ink-muted: #8b949e;
  --accent-focus: #58a6ff;
}

.editor-shell {
  display: grid;
  grid-template-rows: auto 1fr auto;
  height: 100dvh;
  background: var(--surface-canvas);
  color: var(--ink-primary);
}

.editor-tab[data-active='true'] {
  border-bottom: 2px solid var(--accent-focus);
  font-weight: 500;
}
`

const TSCONFIG_JSON = `{
  "compilerOptions": {
    "target": "ES2024",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "jsx": "preserve",
    "noEmit": true
  },
  "include": ["src"]
}
`

const WORKSPACE_JSX_AMBIENT = `declare namespace JSX {
  type Element = Record<string, unknown>
  interface IntrinsicElements {
    [tagName: string]: Record<string, unknown>
  }
}
`

const RELEASE_NOTES_MD = `# Singapore Editor — Live Markdown

Click any formatted line to reveal its raw Markdown syntax, or toggle **Reveal**, **Visual**, and **Source** in the tab bar above.

## Why one engine matters

- **Persistent AVL piece table** keeps every snapshot immutable and resolves anchors across edits.
- *CSS Custom Highlights* paint syntax tokens without wrapping every word in DOM spans.
- Inline rendering runs directly over \`tree-sitter-md\` with zero separate WYSIWYG state tree.

> Read the [architecture notes](https://singapore.shaulavo.dev/docs/concepts/architecture/) for piece-table invariants, virtualization geometry, and worker ownership.

## Capability checklist

- [x] Tree-sitter syntax highlighting with live VS Code JSON themes
- [x] In-browser TypeScript LSP diagnostics, hover, completions, and go-to-definition
- [x] Editable live split and unified diff views
- [x] Rich prompt composer with atomic \`@file\` chips and \`/\` slash commands
- [x] 100,000-line virtualized scrolling without frame drops
- [ ] Try editing this line or toggling a task checkbox!

\`\`\`ts
import { createMarkdownPlugin } from '@singapore-editor/markdown'

const plugin = createMarkdownPlugin({
  mode: 'reveal',
  authoring: true,
})
\`\`\`
`

const DIFF_ORIGINAL = `export interface PieceNode {
  readonly text: string
  readonly priority: number
  readonly height: number
  readonly left: PieceNode | null
  readonly right: PieceNode | null
}

/**
 * Legacy treap insertion split the tree twice and re-merged three subtrees.
 * Tree height drifted between 26 and 33 levels under random edit workloads.
 */
export function insertPiece(tree: PieceNode | null, offset: number, text: string): PieceNode {
  const [left, right] = splitTreap(tree, offset)
  const leaf = createPieceLeaf(text)
  return mergeTreap(mergeTreap(left, leaf), right)
}

export function measureTreeDepth(tree: PieceNode | null): number {
  return tree?.height ?? 0
}
`

const DIFF_MODIFIED = `export interface AvlPieceNode {
  readonly text: string
  readonly height: number
  readonly subtreeLength: number
  readonly left: AvlPieceNode | null
  readonly right: AvlPieceNode | null
}

/**
 * Single root-to-leaf descent with path copying and strict AVL rotations.
 * Keeps depth between 12 and 15 levels (22% to 34% faster random edits).
 *
 * Try editing right inside this diff pane — additions and inline word diffs update live!
 */
export function insertPiece(tree: AvlPieceNode | null, offset: number, text: string): AvlPieceNode {
  const leaf = createPieceLeaf(text)
  return insertAvlInOneDescent(tree, offset, leaf)
}

export function measureTreeDepth(tree: AvlPieceNode | null): number {
  if (!tree) return 0
  return tree.height
}
`

const COLLAB_INITIAL = `// Live 2-pane collaboration powered by @singapore-editor/collaboration.
// Type in either Alice's or Bob's pane — edits and presence carets sync immediately.
// Press Ctrl+Z / Cmd+Z in either pane: undo only reverts that peer's own edits.

export interface PeerEditSession {
  readonly room: string
  readonly transport: 'in-memory' | 'broadcast' | 'webrtc'
  readonly participants: readonly string[]
}

export const activeRoom: PeerEditSession = {
  room: 'singapore-showcase',
  transport: 'in-memory',
  participants: ['Alice', 'Bob'],
}
`

export const CURATED_FILES: readonly DemoFileMeta[] = [
  {
    path: 'src/App.tsx',
    kind: 'code',
    badge: 'LSP',
    languageId: 'tsx',
    description:
      'TSX code editor with Tree-sitter, TypeScript LSP, find/replace, minimap & scope lines',
    initialText: APP_TSX,
  },
  {
    path: 'src/pieceTable.ts',
    kind: 'code',
    badge: 'TS',
    languageId: 'typescript',
    description:
      'Companion TypeScript module for cross-file hover, completions, and go-to-definition',
    initialText: PIECE_TABLE_TS,
  },
  {
    path: 'src/styles.css',
    kind: 'code',
    badge: 'CSS',
    languageId: 'css',
    description: 'CSS syntax highlighting with live VS Code theme switching',
    initialText: STYLES_CSS,
  },
  {
    path: 'docs/release-notes.md',
    kind: 'markdown',
    badge: 'MD',
    languageId: 'markdown',
    description: 'Obsidian-style live inline Markdown (reveal, visual, and source modes)',
    initialText: RELEASE_NOTES_MD,
  },
  {
    path: 'diff/avl-refactor.diff.ts',
    kind: 'diff',
    badge: 'DIFF',
    languageId: 'typescript',
    description: 'Editable live diff with split and unified projections',
    initialText: DIFF_MODIFIED,
    diffOriginal: DIFF_ORIGINAL,
  },
  {
    path: 'composer/prompt.md',
    kind: 'composer',
    badge: 'CHAT',
    languageId: 'markdown',
    description: 'Rich chat/prompt composer with atomic @file chips and / slash commands',
    initialText: 'Review @src/App.tsx and @diff/avl-refactor.diff.ts before shipping the release.',
  },
  {
    path: LARGE_FILE_PATH,
    kind: 'large',
    badge: '100k',
    languageId: 'typescript',
    description: '100,000-line TypeScript file opening and scrolling smoothly',
  },
  {
    path: 'collab/live-peers.ts',
    kind: 'collab',
    badge: 'SYNC',
    languageId: 'typescript',
    description: 'Live 2-pane local collaboration with presence carets and per-peer undo',
    initialText: COLLAB_INITIAL,
  },
  {
    path: 'tsconfig.json',
    kind: 'code',
    badge: 'JSON',
    languageId: 'json',
    description: 'Workspace TypeScript configuration',
    initialText: TSCONFIG_JSON,
  },
]

export const CURATED_DIRECTORIES: readonly string[] = [
  'src',
  'docs',
  'diff',
  'composer',
  'bench',
  'collab',
]

export const DEFAULT_OPEN_TABS: readonly string[] = [
  'src/App.tsx',
  'docs/release-notes.md',
  'diff/avl-refactor.diff.ts',
  'composer/prompt.md',
  LARGE_FILE_PATH,
  'collab/live-peers.ts',
]

let cachedLargeFileText: string | null = null

/** Deterministically builds a 100,000-line TypeScript file on demand (< 25 ms, zero network). */
export function getLargeFileText(): string {
  if (cachedLargeFileText !== null) return cachedLargeFileText
  const lines = Array.from({ length: LARGE_FILE_LINE_COUNT }, (_, index) => {
    if (index === 0) {
      return '// Singapore 100,000-line performance benchmark file (generated locally in memory).'
    }
    if (index === 1) {
      return '// Scroll rapidly, drag the scrollbar, or use the Jump buttons above.'
    }
    if (index === 2) {
      return 'export interface BenchRecord { readonly id: number; readonly bucket: string; readonly checksum: number }'
    }
    if (index === 3) {
      return 'export const BENCH_RECORDS: readonly BenchRecord[] = ['
    }
    if (index === LARGE_FILE_LINE_COUNT - 1) {
      return ']'
    }
    const id = index - 3
    const bucket = id % 4 === 0 ? 'avl-insert' : 'viewport-paint'
    const checksum = (id * 2654435761) >>> 0
    return `  { id: ${id}, bucket: '${bucket}', checksum: 0x${checksum.toString(16).padStart(8, '0')} },`
  })
  cachedLargeFileText = lines.join('\n')
  return cachedLargeFileText
}

export function findCuratedMeta(path: string): DemoFileMeta | undefined {
  for (const item of CURATED_FILES) {
    if (item.path === path) return item
  }
  return undefined
}

export function languageIdForDemoPath(path: string): string {
  const curated = findCuratedMeta(path)
  if (curated) return curated.languageId
  if (path.endsWith('.tsx')) return 'tsx'
  if (path.endsWith('.ts')) return 'typescript'
  if (path.endsWith('.jsx')) return 'jsx'
  if (path.endsWith('.js') || path.endsWith('.mjs')) return 'javascript'
  if (path.endsWith('.md')) return 'markdown'
  if (path.endsWith('.css')) return 'css'
  if (path.endsWith('.json')) return 'json'
  if (path.endsWith('.html')) return 'html'
  return 'plaintext'
}

export function fileLabel(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash >= 0 ? path.slice(slash + 1) : path
}

export function createCell<T>(initial: T): Subscribable<T> & { set(next: T): void } {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(next) {
      value = next
      for (const listener of listeners) listener()
    },
  }
}

export interface DemoWorkspaceStore {
  readonly fs: FileSystemAdapter
  readonly dirtyPaths: Subscribable<ReadonlySet<string>>
  readonly fileList: Subscribable<readonly string[]>
  getText(path: string): string
  getOriginalText(path: string): string
  updateText(path: string, text: string): void
  resetText(path: string): string
  getTypeScriptFiles(): readonly { readonly path: string; readonly text: string }[]
  subscribeText(path: string, listener: () => void): () => void
}

function collectParentDirs(dirs: Set<string>, filePath: string): void {
  for (let slash = filePath.indexOf('/'); slash !== -1; slash = filePath.indexOf('/', slash + 1)) {
    dirs.add(filePath.slice(0, slash))
  }
}

function rebasePathPrefix(path: string, from: string, to: string): string {
  if (path === from) return to
  return `${to}${path.slice(from.length)}`
}

export function createDemoWorkspace(): DemoWorkspaceStore {
  const originals = new Map<string, string>()
  const current = new Map<string, string>()
  const dirs = new Set<string>(CURATED_DIRECTORIES)
  const textListeners = new Map<string, Set<() => void>>()

  for (const file of CURATED_FILES) {
    if (file.initialText !== undefined) {
      originals.set(file.path, file.initialText)
      current.set(file.path, file.initialText)
    }
    collectParentDirs(dirs, file.path)
  }

  let treeRevision = 1
  const buildSnapshot = (): IndexedTreeSnapshot => {
    const entries: { readonly path: string; readonly kind: 'file' | 'directory' }[] = []
    for (const dir of dirs) entries.push({ path: dir, kind: 'directory' })
    for (const file of CURATED_FILES) {
      if (!current.has(file.path) && file.path !== LARGE_FILE_PATH) continue
      entries.push({ path: file.path, kind: 'file' })
    }
    for (const path of current.keys()) {
      if (findCuratedMeta(path)) continue
      entries.push({ path, kind: 'file' })
    }
    return {
      revision: treeRevision,
      entries,
      loadedDirectoryPaths: new Set(['', ...dirs]),
    }
  }

  const listAllPaths = (): readonly string[] => {
    const seen = new Set<string>()
    const result: string[] = []
    for (const file of CURATED_FILES) {
      if (!current.has(file.path) && file.path !== LARGE_FILE_PATH) continue
      seen.add(file.path)
      result.push(file.path)
    }
    for (const path of current.keys()) {
      if (seen.has(path)) continue
      result.push(path)
    }
    return result
  }

  const treeSnapshot = createCell<IndexedTreeSnapshot>(buildSnapshot())
  const dirtyPaths = createCell<ReadonlySet<string>>(new Set())
  const fileList = createCell<readonly string[]>(listAllPaths())

  const pushTree = (): void => {
    treeRevision += 1
    treeSnapshot.set(buildSnapshot())
    fileList.set(listAllPaths())
  }

  const emitTextChange = (path: string): void => {
    const listeners = textListeners.get(path)
    if (!listeners) return
    for (const listener of listeners) listener()
  }

  const syncDirty = (path: string, nextText: string): void => {
    const baseline = path === LARGE_FILE_PATH ? getLargeFileText() : (originals.get(path) ?? '')
    const isDirty = nextText !== baseline
    const prev = dirtyPaths.getSnapshot()
    if (prev.has(path) === isDirty) return
    const next = new Set(prev)
    if (isDirty) next.add(path)
    else next.delete(path)
    dirtyPaths.set(next)
  }

  const getText = (path: string): string => {
    const stored = current.get(path)
    if (stored !== undefined) return stored
    if (path === LARGE_FILE_PATH) return getLargeFileText()
    return ''
  }

  const fs: FileSystemAdapter = {
    workspaceId: 'singapore-demo',
    writable: createCell(true),
    listFiles: async () => listAllPaths(),
    readText: async (path) => getText(path),
    createFile: async (path, content = '') => {
      const text = typeof content === 'string' ? content : new TextDecoder().decode(content)
      collectParentDirs(dirs, path)
      originals.set(path, text)
      current.set(path, text)
      pushTree()
    },
    createDirectory: async (path) => {
      collectParentDirs(dirs, path)
      dirs.add(path)
      pushTree()
    },
    move: async (from, to) => {
      const prefix = `${from}/`
      const movedFiles = Array.from(current.entries()).filter(
        ([path]) => path === from || path.startsWith(prefix),
      )
      const movedDirs = Array.from(dirs).filter((dir) => dir === from || dir.startsWith(prefix))
      if (movedFiles.length === 0 && movedDirs.length === 0) return
      collectParentDirs(dirs, to)
      for (const [path] of movedFiles) {
        current.delete(path)
        originals.delete(path)
      }
      for (const [path, text] of movedFiles) {
        const nextPath = rebasePathPrefix(path, from, to)
        current.set(nextPath, text)
        originals.set(nextPath, text)
      }
      for (const dir of movedDirs) dirs.delete(dir)
      for (const dir of movedDirs) dirs.add(rebasePathPrefix(dir, from, to))
      pushTree()
    },
    remove: async (path) => {
      const prefix = `${path}/`
      for (const key of Array.from(current.keys())) {
        if (key !== path && !key.startsWith(prefix)) continue
        current.delete(key)
        originals.delete(key)
      }
      for (const dir of Array.from(dirs)) {
        if (dir !== path && !dir.startsWith(prefix)) continue
        dirs.delete(dir)
      }
      pushTree()
    },
    indexed: {
      snapshot: treeSnapshot,
      subscribePatches: () => () => undefined,
      requestResync: async () => treeSnapshot.set(buildSnapshot()),
    },
  }

  return {
    fs,
    dirtyPaths,
    fileList,
    getText,
    getOriginalText(path: string): string {
      if (path === LARGE_FILE_PATH) return getLargeFileText()
      return originals.get(path) ?? ''
    },
    updateText(path: string, text: string): void {
      current.set(path, text)
      syncDirty(path, text)
      emitTextChange(path)
    },
    resetText(path: string): string {
      const baseline = path === LARGE_FILE_PATH ? getLargeFileText() : (originals.get(path) ?? '')
      current.set(path, baseline)
      syncDirty(path, baseline)
      emitTextChange(path)
      return baseline
    },
    getTypeScriptFiles() {
      const result: { readonly path: string; readonly text: string }[] = [
        { path: 'src/jsx-ambient.d.ts', text: WORKSPACE_JSX_AMBIENT },
      ]
      for (const [path, text] of current.entries()) {
        if (path === LARGE_FILE_PATH || path.startsWith('diff/') || path.startsWith('collab/')) {
          continue
        }
        if (path.endsWith('.ts') || path.endsWith('.tsx') || path === 'tsconfig.json') {
          result.push({ path, text })
        }
      }
      return result
    },
    subscribeText(path: string, listener: () => void): () => void {
      const set = textListeners.get(path) ?? new Set<() => void>()
      set.add(listener)
      textListeners.set(path, set)
      return () => {
        set.delete(listener)
        if (set.size === 0) textListeners.delete(path)
      }
    },
  }
}
