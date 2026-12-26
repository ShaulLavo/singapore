import {
  createPlugin,
  type EditorPluginContext,
  type EditorViewScope,
  type EditorViewSnapshot,
} from '@singapore-editor/dom'
import {
  EditorDisposableStore,
  type EditorDisposable,
  type EditorScheduledWorkHandle,
  type TextReadSnapshot,
} from '@singapore-editor/core'
import type { MarkdownPresentation } from '@singapore-editor/tree-sitter'
import type { MarkdownPluginOptions } from './plugin'
import { ArticleUpdate } from './articleUpdate'
import './article.css'

export class PreviewMount {
  private readonly observer: EditorDisposable
  private active: EditorDisposableStore | null = null
  private preview: Preview | null = null
  constructor(
    private readonly context: EditorPluginContext,
    private options: MarkdownPluginOptions,
  ) {
    this.observer = context.registerViewContribution({
      createContribution: (view) => ({
        inputs: ['tokens', 'content', 'layout'],
        update: (snapshot) => this.sync(view.hasDocument() && snapshot.languageId === 'markdown'),
        dispose: () => this.sync(false),
      }),
    })
  }

  configure(options: MarkdownPluginOptions) {
    this.options = options
    this.preview?.configure(options)
  }

  private sync(enabled: boolean) {
    if (enabled === Boolean(this.active)) return
    if (!enabled) {
      const previous = this.active
      this.active = null
      this.preview = null
      previous?.dispose()
      return
    }
    const active = new EditorDisposableStore()
    this.active = active
    const plugin = createPlugin({
      name: 'markdown.article',
      view: (scope) => {
        scope.requireReadOnly()
        scope.own(scope.view.requestSyntaxCaptures())
        this.preview = new Preview(scope, this.options)
        scope.own(this.preview)
        scope.watch(
          {
            id: 'markdown.preview',
            kinds: ['content', 'tokens', 'layout'],
            read: (snapshot) => snapshot,
          },
          (snapshot) => this.preview?.update(snapshot),
        )
      },
    })
    const registration = plugin.activate(this.context)
    if (registration && 'dispose' in registration) active.add(registration)
    else for (const item of registration ?? []) active.add(item)
  }

  dispose() {
    this.observer.dispose()
    this.sync(false)
  }
}

type Job = {
  readonly records: Uint32Array
  readonly revision: number
  readonly input: 'open' | 'ended'
  readonly generation: number
}

class Preview {
  private readonly port: HTMLDivElement
  private readonly article: HTMLElement
  private readonly status: HTMLElement
  private readonly content: ArticleUpdate
  private mounted: EditorDisposable | null = null
  private generation = 0
  private revision = -1
  private buffer: object | string | null | undefined
  private large = false
  private running = false
  private scheduled?: EditorScheduledWorkHandle
  private queued: Job | null = null
  private requested = false
  private failedRecords?: Uint32Array
  private model?: MarkdownPresentation
  private pendingRow?: number
  private restore?: { top: number; left: number; selection: Range | null }
  private source?: TextReadSnapshot

  constructor(
    private readonly scope: EditorViewScope,
    private options: MarkdownPluginOptions,
  ) {
    const doc = scope.view.container.ownerDocument
    this.port = doc.createElement('div')
    this.port.className = 'editor-markdown-preview'
    this.port.tabIndex = 0
    this.port.setAttribute('role', 'region')
    this.port.setAttribute('aria-label', 'Markdown preview')
    this.article = doc.createElement('article')
    this.article.setAttribute('aria-label', 'Rendered Markdown')
    this.port.append(this.article)
    this.content = new ArticleUpdate(this.article, scope.view)
    this.status = doc.createElement('div')
    this.status.setAttribute('role', 'status')
    this.status.className = 'editor-markdown-fallback'
    doc.defaultView?.addEventListener('beforeprint', this.beforePrint)
    doc.defaultView?.addEventListener('afterprint', this.afterPrint)
  }

  configure(options: MarkdownPluginOptions) {
    const changed = options.previewInput !== this.options.previewInput
    this.options = options
    if (changed) {
      this.invalidate()
      this.update(this.scope.view.getSnapshot())
      return
    }
    if (this.model) this.content.render(this.model, this.revision, options)
  }

  private invalidate() {
    this.generation++
    this.queued = null
    this.requested = false
    this.failedRecords = undefined
    this.model = undefined
    this.content.invalidate()
    this.port.removeAttribute('data-ready')
    this.port.setAttribute('aria-busy', 'true')
  }

  update(snapshot: EditorViewSnapshot) {
    if (snapshot.languageId !== 'markdown') return
    const buffer = this.scope.editor.getBufferSession()?.buffer ?? snapshot.documentId
    if (buffer !== this.buffer) {
      this.buffer = buffer
      this.large = false
      this.content.reset()
      this.pendingRow = undefined
      this.invalidate()
    }
    if (snapshot.textVersion !== this.revision || snapshot.textSnapshot !== this.source) {
      this.revision = snapshot.textVersion
      this.source = snapshot.textSnapshot
      this.invalidate()
    }
    if (this.requested) return
    const length = snapshot.textSnapshot.length
    this.large = this.large ? length >= 122_880 : length > 131_072
    if (this.large) return this.fallback('Document exceeds the Markdown preview limit.')
    const records = this.scope.editor.getSyntaxRecords()
    if (snapshot.syntaxStatus === 'error') return this.fallback('Markdown parsing failed.')
    if (length && this.status.parentNode && (!records || records.data === this.failedRecords))
      return
    // Keep fallback rows visible until a fresh publication actually succeeds.
    if (!this.status.parentNode || !length) this.mount()
    if (!length) {
      this.requested = true
      this.content.reset()
      this.finish()
      return
    }
    if (!records) {
      if (snapshot.syntaxStatus === 'degraded') this.fallback('Markdown structure unavailable.')
      return
    }
    this.requested = true
    const job = {
      records: records.data,
      revision: this.revision,
      input: this.options.previewInput ?? 'ended',
      generation: this.generation,
    }
    const scheduler = this.scope.view.workScheduler
    if (!scheduler || !this.article.childElementCount || length < 16_384) {
      this.enqueue(job)
      return
    }
    // Queue only after the pause. A stale extraction completing during typing
    // must not pull the latest revision past the scheduler's delay.
    this.scheduled = scheduler.schedule({
      key: this.scope.view.highlightPrefix + '.markdown.article',
      taskClass: 'background-derived',
      delayMs: 120,
      maxDelayMs: job.input === 'open' ? 400 : undefined,
      run: () => this.enqueue(job),
    })
  }

  private enqueue(job: Job) {
    if (job.generation !== this.generation) return
    this.queued = job
    if (!this.running) void this.drain()
  }

  private mount() {
    if (this.mounted) return
    this.status.remove()
    this.mounted = this.scope.editor.mountContentView(this.port, (row) => this.reveal(row))
  }

  private async drain() {
    this.running = true
    while (this.queued) {
      const job = this.queued
      this.queued = null
      await this.read(job)
    }
    this.running = false
  }

  private async read(job: Job) {
    try {
      const { readMarkdownPresentation } = await import('@singapore-editor/tree-sitter')
      if (job.generation !== this.generation) return
      const result = await readMarkdownPresentation(job.records, job.input)
      if (job.generation !== this.generation) return
      if (!result) return this.fallback('Markdown structure unavailable.', job.records)
      this.mount()
      this.model = result
      this.content.render(result, job.revision, this.options)
      this.finish()
    } catch {
      if (job.generation === this.generation) this.fallback('Markdown preview failed.', job.records)
    }
  }

  private finish() {
    this.port.setAttribute('aria-busy', 'false')
    if (this.options.previewInput !== 'open') this.port.dataset.ready = ''
    if (this.pendingRow !== undefined) this.reveal(this.pendingRow)
  }

  private fallback(message: string, failedRecords?: Uint32Array) {
    this.failedRecords = failedRecords
    this.requested = this.large
    this.model = undefined
    this.status.textContent = message + ' Showing read-only source. Preview printing unavailable.'
    if (!this.status.parentNode) this.scope.view.scrollElement.before(this.status)
    const mounted = this.mounted
    this.mounted = null
    this.content.reset()
    mounted?.dispose()
  }

  private reveal(row: number) {
    if (!this.model || !this.source) {
      this.pendingRow = row
      return
    }
    this.pendingRow = undefined
    const offset = this.source.lineRange(
      Math.max(0, Math.min(row, this.source.lineCount - 1)),
    ).start
    const block = this.content.blockAt(offset)
    if (!block) return
    const start = Number(block.dataset.start)
    const size = Math.max(1, Number(block.dataset.end) - start)
    const fraction = Math.max(0, Math.min(1, (offset - start) / size))
    const rect = block.getBoundingClientRect()
    const y = rect.top - this.port.getBoundingClientRect().top + rect.height * fraction
    this.port.scrollTop += y
  }

  private readonly beforePrint = () => {
    if (!this.mounted || !this.port.hasAttribute('data-ready')) return
    const selection = this.port.ownerDocument.getSelection()
    const range =
      selection?.rangeCount && this.article.contains(selection.anchorNode)
        ? selection.getRangeAt(0).cloneRange()
        : null
    this.restore = { top: this.port.scrollTop, left: this.port.scrollLeft, selection: range }
    this.content.flush()
  }

  private readonly afterPrint = () => {
    if (!this.restore) return
    const { top, left, selection } = this.restore
    this.restore = undefined
    this.port.scrollTop = top
    this.port.scrollLeft = left
    if (!selection || selection.collapsed) return
    const native = this.port.ownerDocument.getSelection()
    native?.removeAllRanges()
    native?.addRange(selection)
  }

  dispose() {
    this.scheduled?.cancel()
    this.invalidate()
    const win = this.port.ownerDocument.defaultView
    win?.removeEventListener('beforeprint', this.beforePrint)
    win?.removeEventListener('afterprint', this.afterPrint)
    this.content.dispose()
    this.status.remove()
    this.mounted?.dispose()
    this.mounted = null
  }
}
