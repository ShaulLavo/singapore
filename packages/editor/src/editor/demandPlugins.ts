import type { EditorDisposable } from '@singapore-editor/core'

import type { EditorLanguageFeatureRegistry } from './language/featureRegistry'
import type { EditorDemandPluginLoader, EditorPluginHost } from '../plugins'

type EditorPluginFactory = Awaited<ReturnType<EditorDemandPluginLoader>>

type FactoryResult =
  | { readonly kind: 'ready'; readonly createPlugin: EditorPluginFactory }
  | { readonly kind: 'failed'; readonly error: unknown }

type Installation = {
  settle: ((result: FactoryResult) => void) | null
  registration: EditorDisposable | null
}

export class EditorDemandPlugins implements EditorDisposable {
  private readonly installations = new Map<string, Installation>()
  private readonly transitions = new Map<string, { recheck: boolean }>()
  private readonly subscription: EditorDisposable
  private disposed = false

  public constructor(
    private readonly registry: EditorLanguageFeatureRegistry,
    private readonly host: Pick<EditorPluginHost, 'addPlugin'>,
    private readonly onError: (id: string, error: unknown) => void,
  ) {
    this.subscription = registry.subscribeToDemand((id) => this.reconcile(id))
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.subscription.dispose()
    for (const id of this.installations.keys()) this.stop(id)
  }

  private reconcile(id: string): void {
    if (this.disposed) return
    const load = this.registry.demandFor(id)
    if (!load) return this.stop(id)
    if (this.installations.has(id)) return
    const transition = this.transitions.get(id)
    if (transition) {
      transition.recheck = true
      return
    }

    const entry: Installation = {
      settle: (result) => this.finish(id, entry, result),
      registration: null,
    }
    this.installations.set(id, entry)
    try {
      observeFactory(this.transition(id, load), entry)
    } catch (error) {
      if (this.installations.get(id) === entry) this.fail(id, error)
    }
  }

  private finish(id: string, entry: Installation, result: FactoryResult): void {
    entry.settle = null
    if (result.kind === 'failed') return this.fail(id, result.error)

    try {
      this.transition(id, () => {
        const plugin = result.createPlugin()
        if (this.installations.get(id) !== entry) return
        const registration = this.host.addPlugin(plugin)
        if (this.installations.get(id) !== entry) return registration.dispose()
        entry.registration = registration
      })
    } catch (error) {
      if (this.installations.get(id) === entry) this.fail(id, error)
    }
  }

  private fail(id: string, error: unknown): void {
    this.stop(id)
    this.onError(id, error)
  }

  private stop(id: string): void {
    const entry = this.installations.get(id)
    if (!entry) return
    this.installations.delete(id)
    entry.settle = null
    const registration = entry.registration
    if (registration) this.transition(id, () => registration.dispose())
  }

  private transition<T>(id: string, apply: () => T): T {
    // Plugin callbacks can renew demand before the previous installation releases its registrations.
    const transition = { recheck: false }
    this.transitions.set(id, transition)
    try {
      return apply()
    } finally {
      this.transitions.delete(id)
      if (transition.recheck) this.reconcile(id)
    }
  }
}

function observeFactory(factory: ReturnType<EditorDemandPluginLoader>, entry: Installation): void {
  if (typeof factory === 'function') {
    entry.settle?.({ kind: 'ready', createPlugin: factory })
    return
  }
  // A pending promise retains only this entry. Canceling clears the callback that owns the view.
  void factory.then(
    (createPlugin) => entry.settle?.({ kind: 'ready', createPlugin }),
    (error: unknown) => entry.settle?.({ kind: 'failed', error }),
  )
}
