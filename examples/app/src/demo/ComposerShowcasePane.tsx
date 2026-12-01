import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSubscribable } from '@shaulavo/workbench'
import {
  findMentionRanges,
  MarkdownComposer,
  type ComposerMentionItem,
  type ComposerPresentationMode,
  type ComposerSlashCommand,
  type MarkdownComposerHandle,
} from '@shaulavo/workbench/editor/composer'
import {
  createEditorBufferSession,
  createEditorTextBuffer,
  EditorWorkScheduler,
  type EditorTheme,
} from '@singapore-editor/core'
import { Editor } from '@singapore-editor/dom'
import {
  createHighlightingPlugin,
  type HighlightingService,
  type HighlightingThemeSource,
} from '@singapore-editor/highlighting'
import { createMarkdownPlugin } from '@singapore-editor/markdown'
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
  readonly editorTheme: EditorTheme
  readonly highlightingService: HighlightingService
  readonly highlightingTheme: HighlightingThemeSource
  readonly onOpenFilePath: (path: string) => void
}

const PROSE_FONT = '"Inter Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
const STREAM_CHUNK_CHARS = 24
const STREAM_INTERVAL_MS = 24
const INLINE_MARKDOWN_RE =
  /(\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*|`([^`]+)`)/g

const PRESENTATION_MODES: readonly {
  readonly id: ComposerPresentationMode
  readonly label: string
}[] = [
  { id: 'reveal', label: 'Reveal' },
  { id: 'visual', label: 'Visual' },
  { id: 'source', label: 'Source' },
]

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
    text: 'This composer runs on Singapore (`@singapore-editor/markdown` + atomic inline replacements). Type `@` for file chips, `/` for commands, `Shift+Enter` for a newline, or `Enter` to send.',
    mentions: ['src/App.tsx', 'docs/release-notes.md'],
  },
]

/** Matches Workbench MarkdownComposer's Enter submit normalization, preserving first-line indentation. */
function normalizeSubmittedPrompt(raw: string): string {
  if (!raw.trim()) return ''
  return raw.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()
}

function buildAssistantReply(text: string, mentions: readonly string[]): string {
  const uniqueMentions = Array.from(new Set(mentions))
  if (uniqueMentions.length > 0) {
    const noun = uniqueMentions.length === 1 ? 'file' : 'files'
    const fileList = uniqueMentions.map((item) => `\`${item}\``).join(', ')
    return [
      `### Linked ${uniqueMentions.length} workspace ${noun}`,
      '',
      `Streaming live **inline Markdown** for ${fileList} with *shared* Tree-sitter syntax, ~~static HTML~~ replaced by live \`EditorBufferSession.applyEdits\`, and [architecture notes](https://singapore.shaulavo.dev/docs/concepts/architecture/).`,
      '',
      '```ts',
      `const targets = ${JSON.stringify(uniqueMentions)}`,
      'bufferSession.applyEdits([{ from: end, to: end, text: chunk }])',
      '```',
    ].join('\n')
  }

  return [
    '### Prompt captured',
    '',
    `Received **${text.length} chars** with *live* \`visual\`-mode Markdown streaming (~~raw plain text~~ replaced by [Singapore docs](https://singapore.shaulavo.dev/)).`,
    '',
    '```ts',
    'const markdown = createMarkdownPlugin({ mode: "visual" })',
    '```',
  ].join('\n')
}

function renderInlineMatch(match: RegExpExecArray, key: string): ReactNode {
  if (match[2] !== undefined && match[3] !== undefined) {
    return (
      <a
        key={key}
        className='demo-composer-static-link'
        href={match[3]}
        target='_blank'
        rel='noopener noreferrer'
      >
        {match[2]}
      </a>
    )
  }
  if (match[4] !== undefined) return <strong key={key}>{match[4]}</strong>
  if (match[5] !== undefined) return <del key={key}>{match[5]}</del>
  if (match[6] !== undefined) return <em key={key}>{match[6]}</em>
  if (match[7] !== undefined) {
    return (
      <code key={key} className='demo-composer-inline-code'>
        {match[7]}
      </code>
    )
  }
  return match[0]
}

function renderStaticInlineMarkdown(text: string, keyPrefix: string): readonly ReactNode[] {
  const nodes: ReactNode[] = []
  let lastIndex = 0
  let tokenIndex = 0
  INLINE_MARKDOWN_RE.lastIndex = 0
  for (let match = INLINE_MARKDOWN_RE.exec(text); match; match = INLINE_MARKDOWN_RE.exec(text)) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    nodes.push(renderInlineMatch(match, `${keyPrefix}-${tokenIndex}`))
    tokenIndex += 1
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

type StaticBlock =
  | { readonly kind: 'heading'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string }

function consumeFencedCodeBlock(
  lines: readonly string[],
  startIndex: number,
): { readonly block: StaticBlock; readonly nextIndex: number } {
  const codeLines: string[] = []
  let index = startIndex + 1
  while (index < lines.length && !(lines[index] ?? '').startsWith('```')) {
    codeLines.push(lines[index] ?? '')
    index += 1
  }
  const nextIndex = index < lines.length ? index + 1 : index
  return { block: { kind: 'code', text: codeLines.join('\n') }, nextIndex }
}

function parseStaticMarkdownBlocks(markdown: string): readonly StaticBlock[] {
  const blocks: StaticBlock[] = []
  const lines = markdown.split('\n')
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (!line.trim()) {
      index += 1
      continue
    }
    if (line.startsWith('```')) {
      const consumed = consumeFencedCodeBlock(lines, index)
      blocks.push(consumed.block)
      index = consumed.nextIndex
      continue
    }
    const headingMatch = /^#{1,6}\s+(.*)$/.exec(line)
    if (headingMatch) {
      blocks.push({ kind: 'heading', text: headingMatch[1] ?? '' })
      index += 1
      continue
    }
    blocks.push({ kind: 'paragraph', text: line })
    index += 1
  }
  return blocks
}

function StaticMarkdownTranscript({
  entryId,
  text,
}: {
  readonly entryId: string
  readonly text: string
}) {
  const blocks = useMemo(() => parseStaticMarkdownBlocks(text), [text])
  return (
    <div className='demo-composer-static-markdown' data-testid={`demo-composer-static-${entryId}`}>
      {blocks.map((block, index) => {
        const key = `${entryId}-b${index}`
        if (block.kind === 'heading') {
          return (
            <h3 key={key} className='demo-composer-static-heading'>
              {renderStaticInlineMarkdown(block.text, key)}
            </h3>
          )
        }
        if (block.kind === 'code') {
          return (
            <pre key={key} className='demo-composer-static-code'>
              <code>{block.text}</code>
            </pre>
          )
        }
        return (
          <p key={key} className='demo-composer-msg-body'>
            {renderStaticInlineMarkdown(block.text, key)}
          </p>
        )
      })}
    </div>
  )
}

function nextStreamChunk(text: string, offset: number): string {
  const rawEnd = Math.min(text.length, offset + STREAM_CHUNK_CHARS)
  if (rawEnd >= text.length) return text.slice(offset)
  let end = rawEnd
  const lastCode = text.charCodeAt(end - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff && end < text.length) {
    end += 1
  }
  return text.slice(offset, end)
}

function buildStreamTheme(editorTheme: EditorTheme): EditorTheme {
  return {
    ...editorTheme,
    backgroundColor: 'transparent',
    gutterBackgroundColor: 'transparent',
  }
}

type StreamingMarkdownReplyProps = {
  readonly replyId: string
  readonly fullText: string
  readonly editorTheme: EditorTheme
  readonly highlightingService: HighlightingService
  readonly highlightingTheme: HighlightingThemeSource
  readonly onStreamChunk?: () => void
}

function StreamingMarkdownReply({
  replyId,
  fullText,
  editorTheme,
  highlightingService,
  highlightingTheme,
  onStreamChunk,
}: StreamingMarkdownReplyProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const readInitialTheme = useEffectEvent(() => buildStreamTheme(editorTheme))
  const notifyChunk = useEffectEvent(() => {
    onStreamChunk?.()
  })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const buffer = createEditorTextBuffer('')
    const bufferSession = createEditorBufferSession(buffer)
    const editor = new Editor(host, {
      editability: 'readonly',
      height: 'content',
      theme: readInitialTheme(),
      plugins: [
        createHighlightingPlugin({
          name: 'demo.composer.stream.highlighting',
          service: highlightingService,
          theme: highlightingTheme,
        }),
        createMarkdownPlugin({
          mode: 'visual',
          openLink: (href) => {
            window.open(href, '_blank', 'noopener,noreferrer')
          },
        }),
      ],
      fontFamily: PROSE_FONT,
      fontSize: 14,
      lineHeight: 22,
      wordWrap: true,
      wordWrapBreak: 'word',
      scrollPastEnd: false,
      cursorLineHighlight: {
        rowBackground: false,
        gutterBackground: false,
        gutterNumber: false,
      },
      inputLabel: 'Streaming Markdown reply',
    })
    editor.attachSession(bufferSession, {
      documentId: `composer-stream:${replyId}`,
      languageId: 'markdown',
    })
    editorRef.current = editor

    const scheduler = new EditorWorkScheduler()
    let disposed = false
    let cursor = 0
    const scheduleNext = (): void => {
      if (disposed || cursor >= fullText.length) return
      scheduler.schedule({
        key: 'composer.stream.chunk',
        taskClass: 'visible-render',
        delayMs: STREAM_INTERVAL_MS,
        run: () => {
          if (disposed || cursor >= fullText.length) return
          const chunk = nextStreamChunk(fullText, cursor)
          cursor += chunk.length
          const end = buffer.getSnapshot().length
          bufferSession.applyEdits([{ from: end, to: end, text: chunk }])
          notifyChunk()
          scheduleNext()
        },
      })
    }

    const firstChunk = nextStreamChunk(fullText, 0)
    cursor += firstChunk.length
    bufferSession.applyEdits([{ from: 0, to: 0, text: firstChunk }])
    notifyChunk()
    scheduleNext()

    return () => {
      disposed = true
      scheduler.dispose()
      editorRef.current = null
      editor.dispose()
    }
  }, [replyId, fullText, highlightingService, highlightingTheme])

  useEffect(() => {
    editorRef.current?.setTheme(buildStreamTheme(editorTheme))
  }, [editorTheme])

  return (
    <div
      ref={hostRef}
      className='demo-composer-stream-host'
      data-testid='demo-composer-stream-editor'
    />
  )
}

export function ComposerShowcasePane({
  path,
  workspace,
  editorTheme,
  highlightingService,
  highlightingTheme,
  onOpenFilePath,
}: ComposerShowcasePaneProps) {
  const composerRef = useRef<MarkdownComposerHandle | null>(null)
  const timelineRef = useRef<HTMLDivElement | null>(null)
  const files = useSubscribable(workspace.fileList)
  const [presentation, setPresentation] = useState<ComposerPresentationMode>('reveal')
  const [entries, setEntries] = useState<readonly ComposerEntry[]>(INITIAL_ENTRIES)
  const [activeStreamId, setActiveStreamId] = useState<string | null>(null)
  const [history, setHistory] = useState<readonly string[]>([])

  useEffect(() => {
    const timeline = timelineRef.current
    if (!timeline) return
    timeline.scrollTop = timeline.scrollHeight
  }, [entries.length])

  function handleStreamChunk(): void {
    const timeline = timelineRef.current
    if (!timeline) return
    const distanceFromBottom = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight
    if (distanceFromBottom <= 160) {
      timeline.scrollTop = timeline.scrollHeight
    }
  }

  const knownPaths = useMemo(() => new Set(files), [files])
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
    const assistantId = `assistant-${seq}`
    const assistantEntry: ComposerEntry = {
      id: assistantId,
      role: 'assistant',
      text: buildAssistantReply(payload.text, payload.mentions),
      mentions: payload.mentions,
    }
    setEntries((prev) => prev.concat([userEntry, assistantEntry]))
    setActiveStreamId(assistantId)
    setHistory((prev) => prev.concat([payload.text]))
  }

  function handleSendClick(): void {
    const handle = composerRef.current
    if (!handle) return
    const text = normalizeSubmittedPrompt(handle.getText())
    if (!text) return
    const mentions = findMentionRanges(text, knownPaths).map((range) => range.path)
    handleSubmit({ text, mentions })
    handle.clear()
    handle.focus()
  }

  function renderEntryBody(entry: ComposerEntry): ReactNode {
    if (entry.role === 'assistant' && entry.id === activeStreamId) {
      return (
        <StreamingMarkdownReply
          replyId={entry.id}
          fullText={entry.text}
          editorTheme={editorTheme}
          highlightingService={highlightingService}
          highlightingTheme={highlightingTheme}
          onStreamChunk={handleStreamChunk}
        />
      )
    }
    if (entry.role === 'assistant') {
      return <StaticMarkdownTranscript entryId={entry.id} text={entry.text} />
    }
    return <p className='demo-composer-msg-body'>{entry.text}</p>
  }

  return (
    <div
      className='demo-composer-pane'
      data-demo-pane='composer'
      data-demo-path={path}
      data-composer-mode={presentation}
    >
      <div className='demo-subbanner demo-composer-bar'>
        <span>Rich composer · atomic @file chips · / slash commands · ArrowUp history</span>
        <div className='demo-segmented' role='group' aria-label='Composer markdown presentation'>
          {PRESENTATION_MODES.map((item) => (
            <button
              key={item.id}
              type='button'
              className='demo-seg-btn'
              data-testid={`demo-composer-${item.id}`}
              aria-pressed={presentation === item.id}
              onClick={() => setPresentation(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={timelineRef}
        className='demo-composer-timeline'
        data-testid='demo-composer-timeline'
      >
        {entries.map((entry) => {
          const uniqueMentions = Array.from(new Set(entry.mentions))
          return (
            <article key={entry.id} className='demo-composer-msg' data-role={entry.role}>
              <header className='demo-composer-msg-head'>
                <strong>{entry.role === 'user' ? 'You' : 'Singapore'}</strong>
              </header>
              {renderEntryBody(entry)}
              {uniqueMentions.length > 0 ? (
                <div className='demo-composer-msg-chips'>
                  {uniqueMentions.map((mentionPath) => (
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
          )
        })}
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
            highlightingService={highlightingService}
            highlightingTheme={highlightingTheme}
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
