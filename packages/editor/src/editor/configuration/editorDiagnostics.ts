import type { EditorDiagnostic, EditorOptions, EditorWriteOperation } from '../types'
import type { EditorDocumentController } from '../documentController'
import type { EditorPluginHost } from '../../plugins'
import type { EditorSecondaryWorkScheduler } from '../secondaryWorkScheduler'

type SetupIssue = Exclude<
  EditorDiagnostic,
  { code: 'PLUGIN_CONFLICT' | 'PLUGIN_FAILED' | 'SHORTCUT_CONFLICT' }
>

/** Retain only problems the host can still act on. Reports never contain document text. */
export class EditorDiagnostics {
  private readonly issues = new Map<SetupIssue['code'], SetupIssue>()
  private disposed = false
  private lastLanguage: string | null = null
  private hadLanguagePlugin = false

  constructor(
    private readonly onDiagnostic: EditorOptions['onDiagnostic'],
    private readonly document: EditorDocumentController,
    private readonly plugins: EditorPluginHost,
    private readonly work: EditorSecondaryWorkScheduler,
  ) {}

  inspect(
    plugins: readonly EditorDiagnostic[],
    shortcuts: readonly EditorDiagnostic[],
  ): readonly EditorDiagnostic[] {
    return plugins.concat(shortcuts, Array.from(this.issues.values()))
  }

  report(issue: EditorDiagnostic): void {
    if (this.onDiagnostic) return this.onDiagnostic(issue)
    const dev = (import.meta as ImportMeta & { readonly env?: { readonly DEV?: boolean } }).env?.DEV
    if (dev) console.warn('[Singapore]', issue)
  }

  checkLanguage(source?: 'plugins'): void {
    if (this.disposed) return
    const language = this.languageId
    const claimed = language !== null && this.plugins.hasLanguagePlugin(language)
    // Lazy UI plugins share the document analysis queue. Registering one should
    // not schedule a redundant language check ahead of the next text change.
    if (
      source === 'plugins' &&
      this.lastLanguage === language &&
      this.hadLanguagePlugin === claimed
    )
      return
    this.lastLanguage = language
    this.hadLanguagePlugin = claimed
    if (!language) {
      this.issues.delete('MISSING_LANGUAGE_PROVIDER')
      return
    }
    // A single configuration change can remove and register several providers.
    this.work.schedule({ key: 'editor.diagnostics.language', run: () => this.resolveLanguage() })
  }

  private get languageId(): string | null {
    return this.document.session ? this.document.languageId : this.document.languageFor({}, null)
  }

  private resolveLanguage(): void {
    const languageId = this.languageId
    const viewport = this.plugins.getViewportHighlighter()
    if (
      !languageId ||
      languageId === 'plaintext' ||
      this.plugins.hasHighlighterProviders() ||
      (viewport && viewport.supportsLanguage?.(languageId, this.document.filename) !== false) ||
      this.plugins.hasLanguagePlugin(languageId)
    ) {
      this.issues.delete('MISSING_LANGUAGE_PROVIDER')
      return
    }
    const syntax = this.plugins.getSyntaxProvider()
    if (syntax && syntax.supportsLanguage?.(languageId, this.document.filename) !== false) {
      this.issues.delete('MISSING_LANGUAGE_PROVIDER')
      return
    }
    const current = this.issues.get('MISSING_LANGUAGE_PROVIDER')
    if (current?.code === 'MISSING_LANGUAGE_PROVIDER' && current.languageId === languageId) return
    this.add({
      code: 'MISSING_LANGUAGE_PROVIDER',
      languageId,
      fix: 'Install a plugin for this language in plugins or set languageId to null for plain text.',
    })
  }

  viewportChanged(element: HTMLElement, width: number, height: number): void {
    if (height > 0 || width === 0 || element.dataset.editorHeight === 'content') {
      this.issues.delete('ZERO_HOST_HEIGHT')
      return
    }
    if (this.disposed || this.issues.has('ZERO_HOST_HEIGHT')) return
    this.work.schedule({
      key: 'editor.diagnostics.height',
      run: () => this.checkCollapsedViewport(element),
    })
  }

  private checkCollapsedViewport(element: HTMLElement): void {
    if (!element.isConnected || element.dataset.editorHeight === 'content') return
    if (!element.clientWidth || element.clientHeight) return
    if (getComputedStyle(element).visibility !== 'visible') return
    this.add({
      code: 'ZERO_HOST_HEIGHT',
      setting: 'height',
      fix: "Give the editor host a CSS height or use height: 'content'.",
    })
  }

  readOnlyEdit(operation: EditorWriteOperation, holds: number): void {
    if (this.issues.has('READ_ONLY_EDIT')) return
    this.add({
      code: 'READ_ONLY_EDIT',
      operation,
      reason: holds > 0 ? 'plugin' : 'preference',
      fix:
        holds > 0
          ? 'A plugin requires a read-only view. Release the plugin before editing.'
          : 'Allow editing with editor.update({ readOnly: false }).',
    })
  }

  readOnlyChanged(): void {
    const issue = this.issues.get('READ_ONLY_EDIT')
    if (issue?.code !== 'READ_ONLY_EDIT') return
    const { effective, holds } = this.document.inspectReadOnly()
    const reason = holds > 0 ? 'plugin' : 'preference'
    if (!effective || issue.reason !== reason) this.issues.delete('READ_ONLY_EDIT')
  }

  private add(issue: SetupIssue): void {
    this.issues.set(issue.code, issue)
    this.report(issue)
  }

  dispose(): void {
    this.disposed = true
    this.work.cancel('editor.diagnostics.height')
    this.work.cancel('editor.diagnostics.language')
    this.issues.clear()
  }
}
