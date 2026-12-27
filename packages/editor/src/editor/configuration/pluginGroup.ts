import type { EditorDisposable } from '@singapore-editor/core'
import type { EditorPlugin } from '../../plugins'
import type { PluginInput } from '../types'

function collectPlugins(
  input: PluginInput,
  plugins: EditorPlugin[],
  groups: Set<PluginInput>,
  path: string,
): void {
  if (input === false || input === null || input === undefined) return
  if (Array.isArray(input)) {
    if (groups.has(input)) throw new TypeError('Circular plugin list at ' + path)
    groups.add(input)
    for (const [index, child] of input.entries())
      collectPlugins(child, plugins, groups, path + '[' + index + ']')
    groups.delete(input)
    return
  }
  if (typeof input !== 'object' || !('activate' in input) || typeof input.activate !== 'function')
    throw new TypeError(
      'Expected a plugin at ' + path + '. Pass a preset as editor options or use its plugins list.',
    )
  plugins.push(input)
}

export function flattenPlugins(input: PluginInput): EditorPlugin[] {
  const plugins: EditorPlugin[] = []
  collectPlugins(input, plugins, new Set(), 'plugins')
  return plugins
}

export interface PluginRegistration extends EditorDisposable {
  /** Replace this group's plugins without changing other owners. An empty list disables the group. */
  replace(input: PluginInput): void
}

export class PluginGroup implements PluginRegistration {
  private entries: EditorPlugin[] = []
  constructor(
    readonly name: string,
    private changed?: (group: PluginGroup, removed: boolean) => void,
  ) {}

  get plugins(): readonly EditorPlugin[] {
    return this.entries
  }

  replace(input: PluginInput): void {
    if (!this.changed) return
    this.entries = flattenPlugins(input)
    this.changed(this, false)
  }

  dispose(): void {
    const changed = this.changed
    this.detach()
    changed?.(this, true)
  }

  detach(): void {
    this.changed = undefined
    this.entries = []
  }
}
