import type { EditorDisposable } from '@singapore-editor/core'
import type { EditorPlugin, EditorPluginHost } from '../../plugins'
import type { PluginInput } from '../types'

function collectPlugins(
  input: PluginInput,
  plugins: EditorPlugin[],
  groups: Set<PluginInput>,
): void {
  if (input === false || input === null || input === undefined) return
  if (Array.isArray(input)) {
    if (groups.has(input)) throw new TypeError('Circular plugin list')
    groups.add(input)
    for (const child of input) collectPlugins(child, plugins, groups)
    groups.delete(input)
    return
  }
  if (typeof input !== 'object' || !('activate' in input) || typeof input.activate !== 'function')
    throw new TypeError(
      'Expected a plugin in plugins. Pass a preset as editor options or use its plugins list.',
    )
  plugins.push(input)
}

export function flattenPlugins(input: PluginInput): EditorPlugin[] {
  const plugins: EditorPlugin[] = []
  collectPlugins(input, plugins, new Set())
  return plugins
}

export interface PluginRegistration extends EditorDisposable {
  /** Replace this group's plugins without changing other owners. An empty list disables the group. */
  replace(input: PluginInput): void
}

type Owner = {
  readonly host: EditorPluginHost
  readonly changed: () => void
  readonly release: () => void
}

export class PluginGroup implements PluginRegistration {
  private readonly leases = new Map<EditorPlugin, EditorDisposable>()
  private owner?: Owner
  private pending?: Set<EditorPlugin>
  private applying = false

  mount(
    host: EditorPluginHost,
    plugins: EditorPlugin[],
    changed: () => void,
    release: () => void,
  ): void {
    this.owner = { host, changed, release }
    this.apply(plugins)
  }

  replace(input: PluginInput): void {
    if (this.owner) this.apply(flattenPlugins(input))
  }

  dispose(): void {
    const owner = this.owner
    if (!owner) return
    this.owner = undefined
    owner.release()
    for (const lease of this.leases.values()) lease.dispose()
    this.leases.clear()
    owner.changed()
  }

  // The editor owns the final teardown of every installed plugin.
  detach(): void {
    this.owner = undefined
    this.leases.clear()
  }

  private apply(plugins: EditorPlugin[]): void {
    this.pending = new Set(plugins)
    if (this.applying) return
    this.applying = true
    try {
      while (this.owner && this.pending) this.reconcile(this.owner, this.pending)
    } finally {
      this.pending = undefined
      this.applying = false
    }
    this.owner?.changed()
  }

  private reconcile(owner: Owner, requested: Set<EditorPlugin>): void {
    this.pending = undefined
    for (const [plugin, lease] of this.leases) {
      if (requested.has(plugin)) continue
      this.leases.delete(plugin)
      lease.dispose()
    }
    for (const plugin of requested) {
      if (!this.owner || this.pending) return
      if (this.leases.has(plugin)) continue
      const lease = owner.host.usePlugin(plugin)
      if (!this.owner) return lease.dispose()
      this.leases.set(plugin, lease)
    }
  }
}
