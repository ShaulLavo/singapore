export type WorkbenchMode = 'code' | 'markdown' | 'composer' | 'diff'

export type KitSnippetId = 'react' | 'code' | 'markdown' | 'composer' | 'diff' | 'solid'

export const WORKBENCH_CODE_SAMPLE = `import { useState } from 'react'
import { Editor } from '@singapore-editor/singapore/react'
import { codeEditor } from '@singapore-editor/singapore/code'
import { createLexicalPlugin } from '@singapore-editor/lexical'
import { markdownEditor } from '@singapore-editor/singapore/markdown'
import { tsx } from '@singapore-editor/tree-sitter-languages/tsx'

const base = codeEditor()
const preview = createLexicalPlugin({ mode: 'preview' })
const code = { ...base, wordWrap: true, plugins: [base.plugins, preview, tsx()] }
const notes = markdownEditor({ mode: 'reveal' })

export function Workspace({ text }: { text: string }) {
  const [mode, setMode] = useState<'code' | 'notes'>('code')
  const next = mode === 'code' ? 'notes' : 'code'

  return (
    <section>
      <button type="button" onClick={() => setMode(next)}>
        Switch to {next}
      </button>
      <Editor
        {...(mode === 'code' ? code : notes)}
        documentId={mode === 'code' ? 'App.tsx' : 'Notes.md'}
        languageId={mode === 'code' ? 'tsx' : 'markdown'}
        defaultValue={text}
        style={{ height: '24rem' }}
      />
    </section>
  )
}
`

export const WORKBENCH_MARKDOWN_SAMPLE = `# Release notes

Reveal shows markup near the caret. Visual keeps it hidden while you type.

## Highlights

- **Persistent AVL buffer** keeps every snapshot and stable anchor.
- *CSS Custom Highlights* paint syntax without per-token DOM spans.
- Switch between \`reveal\`, \`visual\`, \`preview\` and \`source\` over the same buffer.

\`\`\`ts
const supported = ['typescript', 'rust', 'python']
const summary = supported.join(', ')
\`\`\`

> Read the [architecture notes](https://singapore.shaulavo.dev/docs/concepts/architecture/) for buffer and worker details.

- [x] Tree-sitter highlighting with VS Code JSON themes
- [x] Unified and split live diff projections
- [ ] Publish umbrella \`@singapore-editor/singapore\` tarball to npm
`

export const WORKBENCH_COMPOSER_SAMPLE =
  'Review @textbuffer/avl.ts and @adr/001-piece-table.md before cutting the release.\nDesktop Enter submits, Shift+Enter adds a newline, and touch keyboards use Send.'

export const COMPOSER_QUICK_CHIPS = [
  '@markdown/plugin.ts',
  '@diff/editor.ts',
  '@collab/session.ts',
] as const

export const WORKBENCH_DIFF_ORIGINAL = `export function insertPiece(tree: PieceNode, offset: number, text: string) {
  const [left, right] = splitTreap(tree, offset)
  const leaf = createPieceLeaf(text)
  return mergeTreap(mergeTreap(left, leaf), right)
}

export function measureTreeDepth(tree: PieceNode): number {
  return tree.height // 26 to 33 levels under treap split/merge
}
`

export const WORKBENCH_DIFF_MODIFIED = `export function insertPiece(tree: AvlNode, offset: number, text: string) {
  // Single root-to-leaf descent with path copying and AVL rebalancing.
  const leaf = createPieceLeaf(text)
  return insertAvlInOneDescent(tree, offset, leaf)
}

export function measureTreeDepth(tree: AvlNode): number {
  return tree.height // 12 to 15 levels; 22% to 34% faster random edits
}
`

export type KitSnippet = {
  readonly id: KitSnippetId
  readonly label: string
  readonly language: 'tsx' | 'typescript'
  readonly subpath: string
  readonly code: string
}

export const KIT_SNIPPETS: readonly KitSnippet[] = [
  {
    id: 'react',
    label: 'React',
    language: 'tsx',
    subpath: '@singapore-editor/singapore/react',
    code: `import { Editor } from '@singapore-editor/singapore/react'
import { codeEditor } from '@singapore-editor/singapore/code'
import { createLexicalPlugin } from '@singapore-editor/lexical'
import { tsx } from '@singapore-editor/tree-sitter-languages/tsx'

const code = codeEditor()
const plugins = [code.plugins, createLexicalPlugin({ mode: 'preview' }), tsx()]

export function CodePanel({ text }: { text: string }) {
  return (
    <Editor
      {...code}
      plugins={plugins}
      documentId="App.tsx"
      languageId="tsx"
      defaultValue={text}
      style={{ height: '32rem' }}
    />
  )
}`,
  },
  {
    id: 'code',
    label: 'Code',
    language: 'typescript',
    subpath: '@singapore-editor/singapore/code',
    code: `import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
import { createLexicalPlugin } from '@singapore-editor/lexical'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const code = codeEditor()
const editor = new Editor(host, {
  ...code,
  plugins: [code.plugins, createLexicalPlugin({ mode: 'preview' }), typescript()],
})
editor.setText('const version = 1\\n')`,
  },
  {
    id: 'markdown',
    label: 'Markdown',
    language: 'typescript',
    subpath: '@singapore-editor/singapore/markdown',
    code: `import { Editor } from '@singapore-editor/singapore'
import { markdownEditor } from '@singapore-editor/singapore/markdown'

const editor = new Editor(host, markdownEditor({ mode: 'reveal' }))
editor.setText('# Notes\\n\\nSome **bold** text.')`,
  },
  {
    id: 'composer',
    label: 'Composer',
    language: 'typescript',
    subpath: '@singapore-editor/singapore/composer',
    code: `import { Editor } from '@singapore-editor/singapore'
import { composer } from '@singapore-editor/singapore/composer'

const editor = new Editor(host, composer({
  placeholder: 'Write a message',
  maxHeight: 240,
  onSubmit: text => send(text),
}))`,
  },
  {
    id: 'diff',
    label: 'Diff',
    language: 'typescript',
    subpath: '@singapore-editor/singapore/diff',
    code: `import { Editor } from '@singapore-editor/singapore'
import { diff } from '@singapore-editor/singapore/diff'

const editor = new Editor(host, diff({
  mode: 'split', original, modified, languageId: 'typescript',
}))`,
  },
  {
    id: 'solid',
    label: 'Solid',
    language: 'tsx',
    subpath: '@singapore-editor/singapore/solid',
    code: `import { Editor } from '@singapore-editor/singapore/solid'
import { markdownEditor } from '@singapore-editor/singapore/markdown'

export function NoteEditor(props: { text: string }) {
  return (
    <Editor
      {...markdownEditor({ mode: 'reveal' })}
      documentId="note.md"
      languageId="markdown"
      defaultValue={props.text}
      style={{ height: '28rem' }}
    />
  )
}`,
  },
] as const
