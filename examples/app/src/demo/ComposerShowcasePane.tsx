import { useMemo, useRef, useState } from 'react'
import { useSubscribable } from '@shaulavo/workbench'
import {
  MarkdownComposer,
  type ComposerMentionItem,
  type ComposerPresentationMode,
  type ComposerSlashCommand,
  type MarkdownComposerHandle,
} from '@shaulavo/workbench/editor/composer'
import { fileLabel, type DemoWorkspaceStore } from './workspace.ts'

type ComposerEntry = {
  readonly id: string
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly mentions: readonly string[]
}

export type ComposerShowcasePaneProps = {
  readonly path: string
  readonly workspace: DemoWorkspaceStore
  readonly onOpenFilePath: (path: string) => void
}

const SLASH_COMMANDS: readonly ComposerSlashCommand[] = [
  {
    id: 'explain',
    name: 'explain',
    description: 'Explain piece-table invariants or highlight pipeline',
    insertText: 'Explain how ',
  },
  {
    id: 'diff',
    name: 'diff',
    description: 'Review AVL diff changes',
    insertText: 'Review the diff in @diff/avl-refactor.diff.ts ',
  },
  {
    id: 'bench',
    name: 'bench',
    description: 'Check 100k-line scroll and open metrics',
    insertText: 'Profile scrolling in @bench/100k-lines.ts ',
  },
  {
    id: 'collab',
    name: 'collab',
    description: 'Inspect live 2-pane collaboration sync',
    insertText: 'Check peer convergence in @collab/live-peers.ts ',
  },
]

const QUICK_CHIPS = [
  'src/App.tsx',
  'docs/release-notes.md',
  'diff/avl-refactor.diff.ts',
  'bench/100k-lines.ts',
] as const

const INITIAL_ENTRIES: readonly ComposerEntry[] = [
  {
    id: 'welcome',
    role: 'assistant',
    text: 'This composer runs on Singapore (@singapore-editor/markdown + atomic inline replacements). Type @ for file chips, / for commands, Shift+Enter for a newline, or Enter to send.',
    mentions: ['src/App.tsx', 'docs/release-notes.md'],
  },
]

function buildAssistantReply(text: string, mentions: readonly string[]): string {
  if (mentions.length > 0) {
    return `Linked ${mentions.length} workspace file${mentions.length === 1 ? '' : 's'} (${mentions.join(', ')}). Click any chip below to jump straight to that tab.`
  }
  return `Captured prompt (${text.length} chars). Try inserting an @file mention or typing / to trigger slash commands.`
}

export function ComposerShowcasePane({
  path,
  workspace,
  onOpenFilePath,
}: ComposerShowcasePaneProps) {
  const composerRef = useRef<MarkdownComposerHandle | null>(null)
  const files = useSubscribable(workspace.fileList)
  const [presentation, setPresentation] = useState<ComposerPresentationMode>('reveal')
  const [entries, setEntries] = useState<readonly ComposerEntry[]>(INITIAL_ENTRIES)
  const [history, setHistory] = useState<readonly string[]>([])

  const mentionItems = useMemo<readonly ComposerMentionItem[]>(
    () =>
      files.map((filePath) => ({
        id: filePath,
        path: filePath,
        label: fileLabel(filePath),
        detail: filePath,
      })),
    [files],
  )

  function handleSubmit(payload: {
    readonly text: string
    readonly mentions: readonly string[]
  }): void {
    const seq = entries.length + 1
    const userEntry: ComposerEntry = {
      id: `user-${seq}`,
      role: 'user',
      text: payload.text,
      mentions: payload.mentions,
    }
    const assistantEntry: ComposerEntry = {
      id: `assistant-${seq}`,
      role: 'assistant',
      text: buildAssistantReply(payload.text, payload.mentions),
      mentions: payload.mentions,
    }
    setEntries((prev) => prev.concat([userEntry, assistantEntry]))
    setHistory((prev) => prev.concat([payload.text]))
  }

  function handleSendClick(): void {
    const handle = composerRef.current
    if (!handle) return
    const text = handle.getText().trim()
    if (!text) return
    const mentions = files.filter((filePath) => text.includes(`@${filePath}`))
    handleSubmit({ text, mentions })
    handle.clear()
    handle.focus()
  }

  return (
    <div className='demo-composer-pane' data-demo-pane='composer' data-demo-path={path}>
      <div className='demo-subbanner demo-composer-bar'>
        <span>Rich composer · atomic @file chips · / slash commands · ArrowUp history</span>
        <div className='demo-segmented' role='group' aria-label='Composer markdown presentation'>
          <button
            type='button'
            className='demo-seg-btn'
            aria-pressed={presentation === 'reveal'}
            onClick={() => setPresentation('reveal')}
          >
            Reveal
          </button>
          <button
            type='button'
            className='demo-seg-btn'
            aria-pressed={presentation === 'source'}
            onClick={() => setPresentation('source')}
          >
            Source
          </button>
        </div>
      </div>

      <div className='demo-composer-timeline' data-testid='demo-composer-timeline'>
        {entries.map((entry) => (
          <article key={entry.id} className='demo-composer-msg' data-role={entry.role}>
            <header className='demo-composer-msg-head'>
              <strong>{entry.role === 'user' ? 'You' : 'Singapore'}</strong>
            </header>
            <p className='demo-composer-msg-body'>{entry.text}</p>
            {entry.mentions.length > 0 ? (
              <div className='demo-composer-msg-chips'>
                {entry.mentions.map((mentionPath) => (
                  <button
                    key={`${entry.id}-${mentionPath}`}
                    type='button'
                    className='demo-chip-link'
                    onClick={() => onOpenFilePath(mentionPath)}
                  >
                    @{mentionPath}
                  </button>
                ))}
              </div>
            ) : null}
          </article>
        ))}
      </div>

      <div className='demo-composer-dock'>
        <div className='demo-composer-quick' aria-label='Quick mention inserts'>
          <span className='demo-composer-quick-label'>Insert:</span>
          {QUICK_CHIPS.map((chipPath) => (
            <button
              key={chipPath}
              type='button'
              className='demo-quick-chip'
              onClick={() => composerRef.current?.insertMention(chipPath)}
            >
              @{fileLabel(chipPath)}
            </button>
          ))}
        </div>

        <div className='demo-composer-input-row'>
          <MarkdownComposer
            ref={composerRef}
            className='demo-composer-editor'
            ariaLabel='Singapore rich prompt composer'
            defaultValue={workspace.getText(path)}
            placeholder='Write a prompt… Type @ for files or / for commands'
            presentation={presentation}
            mentionItems={mentionItems}
            slashCommands={SLASH_COMMANDS}
            promptHistory={history}
            onChange={(nextText) => workspace.updateText(path, nextText)}
            onSubmit={handleSubmit}
          />
          <button
            type='button'
            className='wb-button wb-button-primary demo-composer-send'
            data-testid='demo-composer-send'
            onClick={handleSendClick}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  )
}
