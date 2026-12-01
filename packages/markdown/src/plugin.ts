import type { EditorDisposable } from '@singapore-editor/core'
import { EditorDisposableStore, MutableEditorDisposable } from '@singapore-editor/core/internals'
import type { EditorPlugin, EditorPluginContext } from '@singapore-editor/dom'
import { markdownAuthoringPlugin } from './authoringPlugin'
import { MarkdownProjection } from './projection'

export const MARKDOWN_PLUGIN_NAME = 'singapore.markdown'

/** Source shows Markdown as typed. Reveal shows the source near the selection. Visual keeps the projection applied. */
export type MarkdownMode = 'source' | 'reveal' | 'visual'

export type MarkdownPluginOptions = {
  /** Defaults to reveal. */
  readonly mode?: MarkdownMode
  /** Enables Markdown editing commands. Defaults to false. */
  readonly authoring?: boolean
  readonly openLink?: (href: string) => void
}

type Configuration = Required<Omit<MarkdownPluginOptions, 'openLink'>> &
  Pick<MarkdownPluginOptions, 'openLink'>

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
    mode: options.mode ?? 'reveal',
    authoring: options.authoring ?? false,
    openLink: options.openLink,
  }
}

class MarkdownMount implements EditorDisposable {
  private options = configuration({ mode: 'source' })
  private readonly cleanup = new EditorDisposableStore()
  private readonly syntax = this.cleanup.add(new MutableEditorDisposable())
  private readonly authoring = this.cleanup.add(new MutableEditorDisposable())
  private readonly presentation = this.cleanup.add(new MutableEditorDisposable())
  private projection: MarkdownProjection | null = null
  private syntaxRequested = false

  constructor(private readonly context: EditorPluginContext) {}

  configure(next: Configuration): void {
    const previous = this.options
    this.options = next
    if (next.authoring !== previous.authoring) this.configureAuthoring(next.authoring)
    if (next.mode !== previous.mode || next.openLink !== previous.openLink)
      this.configureProjection(next)
    if (next.mode !== 'source') this.ensureSyntax()
  }

  private configureProjection(options: Configuration): void {
    if (options.mode === 'source') {
      this.projection = null
      this.presentation.value = null
      return
    }
    if (!this.projection) {
      this.projection = new MarkdownProjection(this.context)
      this.presentation.value = this.projection
    }
    this.projection.configure(options.mode === 'visual' ? 'never' : 'touch', {
      openLink: options.openLink,
    })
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
