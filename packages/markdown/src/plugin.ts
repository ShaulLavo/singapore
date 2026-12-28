import {
  type EditorDisposable,
  type EditorToken,
  EditorDisposableStore,
  MutableEditorDisposable,
} from '@singapore-editor/core'
import type { EditorPlugin, EditorPluginContext } from '@singapore-editor/dom'
import { markdownAuthoringPlugin } from './authoringPlugin'
import { MarkerReveal } from './inlineStyles'
import { PreviewMount } from './preview'
import { MarkdownProjection } from './projection'

export const MARKDOWN_PLUGIN_NAME = 'singapore.markdown'

export const MarkdownMode = {
  /** Edit Markdown as typed. */
  source: 'source',
  /** Edit formatted text and show markup near the selection. This is the default. */
  reveal: 'reveal',
  /** Edit formatted text without revealing markers at the selection. */
  visual: 'visual',
  /** Read a rendered article without editing it. */
  preview: 'preview',
} as const
export type MarkdownMode = (typeof MarkdownMode)[keyof typeof MarkdownMode]

export type MarkdownPluginOptions = {
  /** Defaults to reveal. */
  readonly mode?: MarkdownMode
  /** Enables Markdown editing commands. Defaults to false. */
  readonly authoring?: boolean
  /** Use open for streamed chunks, then configure ended on completion. */
  readonly previewInput?: 'open' | 'ended'
  /** No preview images load without host approval. */
  readonly resolveImage?: (src: string) => string | null
  /** Optional synchronous colors while highlightCode resolves, in the same UTF-16 offsets. */
  readonly previewCode?: (value: string, language: string) => readonly Readonly<EditorToken>[]
  /** UTF-16 ranges into the supplied block value. */
  readonly highlightCode?: (
    value: string,
    language: string,
    signal: AbortSignal,
  ) => Promise<readonly Readonly<EditorToken>[]>
  readonly openLink?: (href: string) => void
}

type Configuration = MarkdownPluginOptions & {
  readonly mode: MarkdownMode
  readonly authoring: boolean
}

/** Creates a plugin with no editor, worker, or parser registrations until activation. */
export function createMarkdownPlugin(options: MarkdownPluginOptions = {}): MarkdownPlugin {
  return new MarkdownPlugin(options)
}

/** Applies a complete configuration to an active Markdown plugin without replacing it. */
export function reconfigureMarkdownPlugin(
  active: EditorPlugin,
  next: MarkdownPluginOptions,
): boolean {
  if (!(active instanceof MarkdownPlugin)) return false
  active.configure(next)
  return true
}

export class MarkdownPlugin implements EditorPlugin {
  readonly name = MARKDOWN_PLUGIN_NAME
  readonly primaryLanguage = { id: 'markdown', extensions: ['.md', '.markdown'] }
  private readonly mounts = new Set<MarkdownMount>()
  private options: Configuration

  constructor(options: MarkdownPluginOptions) {
    this.options = configuration(options)
  }

  configure(options: MarkdownPluginOptions): void {
    this.options = configuration(options)
    for (const mount of this.mounts) mount.configure(this.options)
  }

  activate(context: EditorPluginContext): EditorDisposable {
    const mount = new MarkdownMount(context)
    mount.configure(this.options)
    this.mounts.add(mount)
    return {
      dispose: () => {
        this.mounts.delete(mount)
        mount.dispose()
      },
    }
  }
}

function configuration(options: MarkdownPluginOptions): Configuration {
  return {
    ...options,
    mode: options.mode ?? MarkdownMode.reveal,
    authoring: options.mode !== MarkdownMode.preview && (options.authoring ?? false),
  }
}

class MarkdownMount implements EditorDisposable {
  private options = configuration({ mode: MarkdownMode.source })
  private readonly cleanup = new EditorDisposableStore()
  private readonly syntax = this.cleanup.add(new MutableEditorDisposable())
  private readonly authoring = this.cleanup.add(new MutableEditorDisposable())
  private readonly presentation = this.cleanup.add(new MutableEditorDisposable())
  private preview: PreviewMount | null = null
  private projection: MarkdownProjection | null = null
  private syntaxRequested = false

  constructor(private readonly context: EditorPluginContext) {}

  configure(next: Configuration): void {
    const previous = this.options
    this.options = next
    if (next.authoring !== previous.authoring) this.configureAuthoring(next.authoring)
    if (
      next.mode === MarkdownMode.preview ||
      next.mode !== previous.mode ||
      next.openLink !== previous.openLink
    )
      this.configureProjection(next)
    if (next.mode !== MarkdownMode.source) this.ensureSyntax()
  }

  private configureProjection(options: Configuration): void {
    if (options.mode === MarkdownMode.preview) {
      if (this.preview) return this.preview.configure(options)
      this.projection = null
      this.presentation.value = null
      this.preview = new PreviewMount(this.context, options)
      this.presentation.value = this.preview
      return
    }
    if (this.preview) {
      this.preview = null
      this.presentation.value = null
    }
    if (options.mode === MarkdownMode.source) {
      this.projection = null
      this.presentation.value = null
      return
    }
    if (!this.projection) {
      this.projection = new MarkdownProjection(this.context)
      this.presentation.value = this.projection
    }
    const reveal = options.mode === MarkdownMode.visual ? MarkerReveal.never : MarkerReveal.touch
    this.projection.configure(reveal, { openLink: options.openLink })
  }

  private configureAuthoring(enabled: boolean): void {
    if (!enabled) {
      this.authoring.value = null
      return
    }
    const plugin = markdownAuthoringPlugin(() => this.ensureSyntax())
    const registration = plugin.activate(this.context)
    const cleanup = new EditorDisposableStore()
    if (registration && 'dispose' in registration) cleanup.add(registration)
    else for (const item of registration ?? []) cleanup.add(item)
    this.authoring.value = cleanup
  }

  private ensureSyntax(): void {
    if (this.syntaxRequested) return
    this.syntaxRequested = true
    this.syntax.value = mountLazySyntax(this.context)
  }

  dispose(): void {
    this.cleanup.dispose()
  }
}

function mountLazySyntax(context: EditorPluginContext): EditorDisposable {
  const registration = new MutableEditorDisposable()
  let disposed = false
  void import('./syntax')
    .then(({ mountMarkdownSyntax }) => {
      if (!disposed) registration.value = mountMarkdownSyntax(context)
    })
    .catch((error: unknown) => {
      if (disposed) return
      context.log({
        action: 'markdown.syntax.load_failed',
        level: 'error',
        error: { message: error instanceof Error ? error.message : String(error) },
      })
    })
  return {
    dispose() {
      disposed = true
      registration.dispose()
    },
  }
}
