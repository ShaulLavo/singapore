import {
  createPortableAbortController,
  type PortableAbortController,
  type PortableAbortSignal,
} from '../../runtime/cancellation'
import type { EditorTextBuffer } from '../model/documentSession'
import type { DocumentTextSnapshot } from '../model/documentTextSnapshot'
import type {
  EditorHighlighterRuntime,
  EditorHighlighterSession,
  EditorHighlightResult,
} from '../../syntax/highlighter'
import {
  loadOrderedHighlighterTheme,
  themeCohortIsCurrent,
  type ThemeCohort,
} from '../../syntax/providerTheme'
import type { EditorTheme } from '../../theme'
import { completeDocumentCleanup } from './documentCleanup'
import type { DocumentContributionScope, DocumentDelivery, DocumentRead } from './documentDelivery'
import { waitForDocumentWork as interruptible } from './documentWork'
import type { DocumentSyncPoint } from '../model/editChain'
import { EditorEventSource } from '../../runtime/emitter'
import type { EditorWorkSchedulerLike, EditorWorkTaskClass } from '../../runtime/workScheduler'
import {
  AnalysisEntry,
  cancelled,
  observeRetainedEvent,
  refreshRetainedAnalysis,
  type AnalysisSession,
  type EditorAnalysisRead,
  type RetentionChanges,
} from './entry'

export type EditorRetainedHighlighterSession = EditorHighlighterSession & {
  readonly runtimeSessionId: string
  read(): HighlighterAnalysisRead
  waitForProviderTheme(signal: PortableAbortSignal): Promise<ProviderThemeOutcome>
  readProducedTokens(): EditorHighlightResult | null
  onDidProduceTokens(listener: () => void): () => void
}

export function readRetainedHighlighterResult(
  session: EditorRetainedHighlighterSession,
  snapshot: DocumentTextSnapshot,
): Promise<EditorHighlightResult> {
  const read = session.read()
  if (read.kind === 'ready') return Promise.resolve(read.result)
  if (read.kind === 'failed') return Promise.reject(read.error)
  return session.refresh(snapshot)
}
type ProviderThemeOutcome =
  | { readonly kind: 'ready'; readonly theme: EditorTheme | null }
  | { readonly kind: 'failed'; readonly error: unknown }
type HighlighterAnalysisRead =
  | Extract<EditorAnalysisRead<EditorHighlightResult>, { kind: 'pending' | 'failed' }>
  | (Extract<EditorAnalysisRead<EditorHighlightResult>, { kind: 'ready' }> & {
      readonly providerTheme: ProviderThemeOutcome
    })
class HighlighterAnalysisSession implements AnalysisSession<EditorHighlightResult> {
  private readonly produced = new EditorEventSource<void>({ action: 'document.highlighter.tokens' })
  private producedTokens: {
    readonly point: DocumentSyncPoint
    readonly configuration: unknown
    readonly signal: PortableAbortSignal
    readonly result: EditorHighlightResult
  } | null = null
  private readonly invalidCohort = {}
  private providerTheme: ProviderThemeOutcome | null = null
  private themeWork: Promise<ProviderThemeOutcome> | null = null
  private readonly lifetime = createPortableAbortController()
  private configurationWork: PortableAbortController | null = null

  constructor(
    private readonly highlighter: EditorHighlighterRuntime,
    private readonly cohort: ThemeCohort,
  ) {}

  configurationKey(): unknown {
    return themeCohortIsCurrent(this.cohort)
      ? this.highlighter.configurationKey?.()
      : this.invalidCohort
  }

  analyze(read: DocumentRead, signal: PortableAbortSignal): Promise<EditorHighlightResult> {
    const configuration = this.configurationKey()
    const tokens = this.highlighter.analyze(read, signal).then((result) => {
      signal.throwIfAborted()
      if (configuration !== this.configurationKey()) throw cancelled()
      this.producedTokens = { point: read.revision.point, configuration, signal, result }
      if (!this.providerTheme && this.cohort.some((provider) => provider.loadTheme))
        this.produced.fire()
      return result
    })
    return this.combine(tokens, signal)
  }

  readProducedTokens(point: DocumentSyncPoint | null): EditorHighlightResult | null {
    const produced = this.producedTokens
    if (!produced || this.lifetime.signal.aborted || produced.signal.aborted) return null
    if (produced.point !== point || produced.configuration !== this.configurationKey()) return null
    return produced.result
  }

  onDidProduceTokens(listener: () => void): () => void {
    const subscription = this.produced.subscribe(listener)
    return () => subscription.dispose()
  }

  retainedTokens(): EditorHighlightResult | null {
    return this.producedTokens?.result ?? null
  }

  themeOutcome(): ProviderThemeOutcome {
    return this.providerTheme ?? { kind: 'ready', theme: null }
  }

  waitForProviderTheme(signal: PortableAbortSignal): Promise<ProviderThemeOutcome> {
    if (!themeCohortIsCurrent(this.cohort)) return Promise.reject(cancelled())
    return interruptible(
      this.providerTheme
        ? Promise.resolve(this.providerTheme)
        : (this.themeWork ??= this.loadTheme(this.lifetime.signal)),
      signal,
    )
  }

  invalidateTheme(): void {
    this.configurationWork?.abort()
    this.providerTheme = null
    this.themeWork = null
  }

  dispose(): void {
    this.lifetime.abort()
    this.producedTokens = null
    this.invalidateTheme()
    this.highlighter.dispose()
  }

  private async combine(
    tokens: Promise<EditorHighlightResult>,
    signal: PortableAbortSignal,
  ): Promise<EditorHighlightResult> {
    const [highlight, theme] = await Promise.allSettled([tokens, this.waitForProviderTheme(signal)])
    if (theme.status === 'rejected') throw theme.reason
    if (highlight.status === 'rejected') throw highlight.reason
    signal.throwIfAborted()
    if (!themeCohortIsCurrent(this.cohort)) throw cancelled()
    return highlight.value
  }

  private async loadTheme(owner: PortableAbortSignal): Promise<ProviderThemeOutcome> {
    const work = createPortableAbortController()
    this.configurationWork = work
    const abort = () => work.abort(owner.reason)
    owner.addEventListener('abort', abort, { once: true })
    if (owner.aborted) abort()
    try {
      const theme = await interruptible(
        loadOrderedHighlighterTheme(this.cohort, work.signal),
        work.signal,
      )
      work.signal.throwIfAborted()
      if (!themeCohortIsCurrent(this.cohort)) throw cancelled()
      const outcome = { kind: 'ready' as const, theme: theme ?? null }
      this.providerTheme = outcome
      return outcome
    } catch (error) {
      work.signal.throwIfAborted()
      const outcome = { kind: 'failed' as const, error }
      this.providerTheme = outcome
      return outcome
    } finally {
      owner.removeEventListener('abort', abort)
      if (this.configurationWork === work) this.configurationWork = null
    }
  }
}

export class HighlighterEntry extends AnalysisEntry<EditorHighlightResult> {
  readonly family = 'highlighter'

  borrow(signal?: PortableAbortSignal): EditorRetainedHighlighterSession {
    return highlighterLease(this, this.highlighterSession, signal)
  }

  private readonly highlighter: HighlighterAnalysisSession
  private readonly themes = new EditorEventSource<void>({ action: 'document.highlighter.theme' })
  private unsubscribeTheme: (() => void) | void
  private readonly unsubscribeProduced: () => void
  constructor(
    buffer: EditorTextBuffer,
    readonly highlighterSession: EditorHighlighterRuntime,
    delivery: DocumentDelivery,
    sourceScope: DocumentContributionScope,
    scheduler: EditorWorkSchedulerLike,
    runtimeSessionId: string,
    retention: RetentionChanges,
    scheduling: 'requested' | 'ordered' | 'pinned' = 'ordered',
    readonly cohort: ThemeCohort = [],
  ) {
    const adapter = new HighlighterAnalysisSession(highlighterSession, cohort)
    super(
      buffer,
      adapter,
      delivery,
      sourceScope,
      scheduler,
      runtimeSessionId,
      retention,
      scheduling,
    )
    this.highlighter = adapter
    this.unsubscribeProduced = adapter.onDidProduceTokens(() => this.retention.changed())
    this.unsubscribeTheme = highlighterSession.onDidChangeTheme?.(() => {
      this.refresh()
      this.themes.fire()
    })
  }
  protected override workTaskClass(): EditorWorkTaskClass {
    return 'viewport-derived'
  }

  override read(): HighlighterAnalysisRead {
    if (!themeCohortIsCurrent(this.cohort)) {
      this.highlighter.invalidateTheme()
      return { kind: 'failed', revision: this.buffer.getRevision(), error: cancelled() }
    }
    const state = super.read()
    return state.kind === 'ready'
      ? { ...state, providerTheme: this.highlighter.themeOutcome() }
      : state
  }

  override refresh(): void {
    this.highlighter.invalidateTheme()
    super.refresh()
  }
  override dispose(): void {
    if (!this.stop()) return
    const unsubscribe = this.unsubscribeTheme
    this.unsubscribeTheme = undefined
    completeDocumentCleanup([
      () => unsubscribe?.(),
      this.unsubscribeProduced,
      () => this.highlighter.dispose(),
      () => this.finishDispose(),
    ])
  }
  onDidChangeTheme(listener: () => void): () => void {
    const subscription = this.themes.subscribe(listener)
    return () => subscription.dispose()
  }

  waitForProviderTheme(signal: PortableAbortSignal): Promise<ProviderThemeOutcome> {
    return this.highlighter.waitForProviderTheme(signal)
  }

  readProducedTokens(): EditorHighlightResult | null {
    if (this.signal.aborted || this.queuedPoint !== this.buffer.getDocumentSyncPoint()) return null
    if (!this.isConfigurationCurrent()) return null
    return this.highlighter.readProducedTokens(this.queuedPoint)
  }

  onDidProduceTokens(listener: () => void): () => void {
    return this.highlighter.onDidProduceTokens(listener)
  }

  override retainedResults(): readonly EditorHighlightResult[] {
    const produced = this.highlighter.retainedTokens()
    const results = super.retainedResults()
    return produced ? results.concat(produced) : results
  }
}

function highlighterLease(
  entry: HighlighterEntry,
  session: EditorHighlighterRuntime,
  signal?: PortableAbortSignal,
): EditorRetainedHighlighterSession {
  const lease = entry.lease(signal)
  const refresh = refreshRetainedAnalysis(
    entry,
    () => entry.current(),
    () => {
      const read = entry.read()
      return (
        read.kind === 'failed' || (read.kind === 'ready' && read.providerTheme.kind === 'failed')
      )
    },
  )
  return {
    runtimeSessionId: entry.runtimeSessionId,
    refresh: () => lease.wait(refresh),
    waitForProviderTheme: (signal) => lease.wait(() => entry.waitForProviderTheme(signal)),
    readProducedTokens: () => (lease.signal.aborted ? null : entry.readProducedTokens()),
    onDidProduceTokens: (listener) =>
      observeRetainedEvent(lease.signal, entry.onDidProduceTokens.bind(entry), listener),
    applyChange: () => lease.wait(() => entry.current()),
    onDidChangeTheme: session.onDidChangeTheme
      ? (listener) => {
          if (lease.signal.aborted) return
          const unsubscribe = entry.onDidChangeTheme(listener)
          if (!unsubscribe) return
          const release = () => {
            unsubscribe?.()
            lease.signal.removeEventListener('abort', release)
          }
          lease.signal.addEventListener('abort', release, { once: true })
          return release
        }
      : undefined,
    read: () => {
      if (lease.signal.aborted)
        return { kind: 'failed', revision: entry.buffer.getRevision(), error: cancelled() }
      const read = entry.read()
      if (read.kind !== 'ready') return read
      return {
        ...read,
        result: read.result,
        providerTheme: read.providerTheme,
      }
    },
    dispose: lease.dispose,
  }
}
