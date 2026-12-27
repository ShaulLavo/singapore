import { previewOptions } from './markdownPreview.ts'
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSubscribable } from '@shaulavo/workbench'
import {
  findMentionRanges,
  MarkdownComposer,
  type ComposerMentionItem,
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

type InlineRun =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'strong'; readonly text: string }
  | { readonly kind: 'em'; readonly text: string }
  | { readonly kind: 'del'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'link'; readonly href: string; readonly children: readonly InlineRun[] }

type StructuredReply = {
  readonly heading?: string
  readonly body: readonly InlineRun[]
  readonly codeBlock?: {
    readonly language: string
    readonly lines: readonly string[]
  }
}

type ComposerEntry =
  | {
      readonly id: string
      readonly role: 'user'
      readonly text: string
      readonly mentions: readonly string[]
    }
  | {
      readonly id: string
      readonly role: 'assistant'
      readonly reply: StructuredReply
      readonly markdown: string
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

const PRESENTATION_MODES = [
  { id: 'reveal', label: 'Reveal' },
  { id: 'source', label: 'Source' },
] as const

type PromptMode = (typeof PRESENTATION_MODES)[number]['id']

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

function serializeInlineRun(run: InlineRun): string {
  switch (run.kind) {
    case 'text':
      return run.text
    case 'strong':
      return `**${run.text}**`
    case 'em':
      return `*${run.text}*`
    case 'del':
      return `~~${run.text}~~`
    case 'code':
      return `\`${run.text}\``
    case 'link':
      return `[${run.children.map(serializeInlineRun).join('')}](${run.href})`
  }
}

function serializeReplyToMarkdown(reply: StructuredReply): string {
  const sections: string[] = []
  if (reply.heading) sections.push(`### ${reply.heading}`)
  sections.push(reply.body.map(serializeInlineRun).join(''))
  if (reply.codeBlock) {
    sections.push(
      [`\`\`\`${reply.codeBlock.language}`].concat(reply.codeBlock.lines, ['```']).join('\n'),
    )
  }
  return sections.join('\n\n')
}

function renderInlineRun(run: InlineRun, key: string): ReactNode {
  switch (run.kind) {
    case 'text':
      return run.text
    case 'strong':
      return <strong key={key}>{run.text}</strong>
    case 'em':
      return <em key={key}>{run.text}</em>
    case 'del':
      return <del key={key}>{run.text}</del>
    case 'code':
      return (
        <code key={key} className='demo-composer-inline-code'>
          {run.text}
        </code>
      )
    case 'link':
      return (
        <a
          key={key}
          className='demo-composer-static-link'
          href={run.href}
          target='_blank'
          rel='noopener noreferrer'
        >
          {run.children.map((child, idx) => renderInlineRun(child, `${key}-${idx}`))}
        </a>
      )
  }
}

const WELCOME_REPLY: StructuredReply = {
  body: [
    { kind: 'text', text: 'This composer runs on Singapore (' },
    { kind: 'code', text: '@singapore-editor/markdown' },
    { kind: 'text', text: ' + atomic inline replacements). Type ' },
    { kind: 'code', text: '@' },
    { kind: 'text', text: ' for file chips, ' },
    { kind: 'code', text: '/' },
    { kind: 'text', text: ' for commands, ' },
    { kind: 'code', text: 'Shift+Enter' },
    { kind: 'text', text: ' for a newline, or ' },
    { kind: 'code', text: 'Enter' },
    { kind: 'text', text: ' to send.' },
  ],
}

const INITIAL_ENTRIES: readonly ComposerEntry[] = [
  {
    id: 'welcome',
    role: 'assistant',
    reply: WELCOME_REPLY,
    markdown: serializeReplyToMarkdown(WELCOME_REPLY),
    mentions: ['src/App.tsx', 'docs/release-notes.md'],
  },
]

/** Matches Workbench MarkdownComposer's Enter submit normalization, preserving first-line indentation. */
function normalizeSubmittedPrompt(raw: string): string {
  if (!raw.trim()) return ''
  return raw.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()
}

function buildMentionCodeRuns(mentions: readonly string[]): InlineRun[] {
  const runs: InlineRun[] = []
  for (let index = 0; index < mentions.length; index += 1) {
    if (index > 0) runs.push({ kind: 'text', text: ', ' })
    runs.push({ kind: 'code', text: mentions[index]! })
  }
  return runs
}

function buildAssistantReply(text: string, mentions: readonly string[]): StructuredReply {
  const uniqueMentions = Array.from(new Set(mentions))
  if (uniqueMentions.length > 0) {
    const noun = uniqueMentions.length === 1 ? 'file' : 'files'
    return {
      heading: `Linked ${uniqueMentions.length} workspace ${noun}`,
      body: (
        [
          { kind: 'text', text: 'Streaming live ' },
          { kind: 'strong', text: 'inline Markdown' },
          { kind: 'text', text: ' for ' },
        ] as InlineRun[]
      ).concat(buildMentionCodeRuns(uniqueMentions), [
        { kind: 'text', text: ' with ' },
        { kind: 'em', text: 'shared' },
        { kind: 'text', text: ' Tree-sitter syntax, ' },
        { kind: 'del', text: 'static HTML' },
        { kind: 'text', text: ' replaced by live ' },
        { kind: 'code', text: 'EditorBufferSession.applyEdits' },
        { kind: 'text', text: ', and ' },
        {
          kind: 'link',
          href: 'https://singapore.shaulavo.dev/docs/concepts/architecture/',
          children: [{ kind: 'text', text: 'architecture notes' }],
        },
        { kind: 'text', text: '.' },
      ]),
      codeBlock: {
        language: 'ts',
        lines: [
          `const targets = ${JSON.stringify(uniqueMentions)}`,
          'bufferSession.applyEdits([{ from: end, to: end, text: chunk }])',
        ],
      },
    }
  }

  return {
    heading: 'Prompt captured',
    body: [
      { kind: 'text', text: 'Received ' },
      { kind: 'strong', text: `${text.length} chars` },
      { kind: 'text', text: ' with ' },
      { kind: 'em', text: 'live' },
      { kind: 'text', text: ' ' },
      { kind: 'code', text: 'preview' },
      { kind: 'text', text: '-mode Markdown streaming (' },
      { kind: 'del', text: 'raw plain text' },
      { kind: 'text', text: ' replaced by ' },
      {
        kind: 'link',
        href: 'https://singapore.shaulavo.dev/',
        children: [{ kind: 'text', text: 'Singapore docs' }],
      },
      { kind: 'text', text: ').' },
    ],
    codeBlock: {
      language: 'ts',
      lines: ['const markdown = createMarkdownPlugin({ mode: "preview" })'],
    },
  }
}

function StaticReplyView({
  entryId,
  reply,
}: {
  readonly entryId: string
  readonly reply: StructuredReply
}) {
  return (
    <div className='demo-composer-static-markdown' data-testid={`demo-composer-static-${entryId}`}>
      {reply.heading ? <h3 className='demo-composer-static-heading'>{reply.heading}</h3> : null}
      <p className='demo-composer-msg-body'>
        {reply.body.map((run, index) => renderInlineRun(run, `${entryId}-r${index}`))}
      </p>
      {reply.codeBlock ? (
        <pre className='demo-composer-static-code'>
          <code>{reply.codeBlock.lines.join('\n')}</code>
        </pre>
      ) : null}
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
  const markdown = useMemo(
    () => createMarkdownPlugin({ mode: 'preview', previewInput: 'open' }),
    [],
  )
  const [completedReplyId, setCompletedReplyId] = useState<string | null>(null)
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
        markdown,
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
    // Give the demo reader a chance to display each chunk before its revision
    // is superseded. A slow first parse can otherwise hide the entire stream.
    const rendered = new MutationObserver(advance)
    function advance(): void {
      if (disposed || hostRef.current?.querySelector('.editor-markdown-preview[aria-busy="true"]'))
        return
      rendered.disconnect()
      notifyChunk()
      if (cursor >= fullText.length) {
        setCompletedReplyId(replyId)
        return
      }
      scheduler.schedule({
        key: 'composer.stream.chunk',
        taskClass: 'visible-render',
        delayMs: STREAM_INTERVAL_MS,
        run: appendChunk,
      })
    }

    const appendChunk = (): void => {
      if (disposed || cursor >= fullText.length) return
      const chunk = nextStreamChunk(fullText, cursor)
      cursor += chunk.length
      const end = buffer.getSnapshot().length
      bufferSession.applyEdits([{ from: end, to: end, text: chunk }])
      rendered.observe(host, { subtree: true, childList: true, attributeFilter: ['aria-busy'] })
      advance()
    }

    appendChunk()

    return () => {
      disposed = true
      rendered.disconnect()
      scheduler.dispose()
      editorRef.current = null
      editor.dispose()
    }
  }, [replyId, fullText, highlightingService, highlightingTheme, markdown])

  useEffect(() => {
    editorRef.current?.setTheme(buildStreamTheme(editorTheme))
    markdown.configure({
      ...previewOptions(highlightingService, editorTheme),
      previewInput: completedReplyId === replyId ? 'ended' : 'open',
    })
  }, [editorTheme, markdown, highlightingService, completedReplyId, replyId])

  return (
    <div
      ref={hostRef}
      className='demo-composer-stream-host'
      data-testid='demo-composer-stream-editor'
      data-stream-complete={completedReplyId === replyId ? 'true' : 'false'}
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
  const [presentation, setPresentation] = useState<PromptMode>('reveal')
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
    const reply = buildAssistantReply(payload.text, payload.mentions)
    const assistantEntry: ComposerEntry = {
      id: assistantId,
      role: 'assistant',
      reply,
      markdown: serializeReplyToMarkdown(reply),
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
    if (entry.role === 'user') {
      return <p className='demo-composer-msg-body'>{entry.text}</p>
    }
    if (entry.id === activeStreamId) {
      return (
        <StreamingMarkdownReply
          replyId={entry.id}
          fullText={entry.markdown}
          editorTheme={editorTheme}
          highlightingService={highlightingService}
          highlightingTheme={highlightingTheme}
          onStreamChunk={handleStreamChunk}
        />
      )
    }
    return <StaticReplyView entryId={entry.id} reply={entry.reply} />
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
