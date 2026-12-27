import { flattenPlugins, PluginGroup, type PluginRegistration } from './pluginGroup'
import { PluginRequests, type PluginRequest } from './pluginRequests'
import type { EditorPlugin, EditorPluginHost } from '../../plugins'
import type { EditorDiagnostic, PluginInput } from '../types'
import type { EditorConfigurationOptions } from './editorConfiguration'

type ActivePlugin = {
  readonly descriptor: PluginRequest
  readonly plugin: EditorPlugin
}

type ApplyConfiguration = (
  options: EditorConfigurationOptions,
  reconcilePlugins: () => void,
) => void

type Reconfiguration = {
  readonly options: EditorConfigurationOptions
  readonly apply?: ApplyConfiguration
}

type InstalledOptions = {
  readonly plugins?: readonly EditorPlugin[]
}

export class EditorPluginReconciler {
  private active = new Map<string, ActivePlugin>()
  private options: InstalledOptions = {}
  private applying: EditorConfigurationOptions | null = null
  private pending: Reconfiguration | null = null
  private disposed = false
  private dirty = false
  private readonly groups = new Set<PluginGroup>()

  private nextGroup = 1
  private installed: readonly EditorPlugin[] = []
  private conflicts: readonly EditorDiagnostic[] = []

  constructor(
    private readonly host: EditorPluginHost,
    private readonly onDiagnostic?: (report: EditorDiagnostic) => void,
  ) {}

  get diagnostics(): readonly EditorDiagnostic[] {
    return this.conflicts
  }

  add(input: PluginInput, changed: () => void): PluginRegistration {
    if (this.disposed) return new PluginGroup('disposed')
    const group = new PluginGroup('add(' + this.nextGroup++ + ')', (source, removed) => {
      if (removed) this.groups.delete(source)
      else this.groups.add(source)
      this.dirty = true
      if (this.pending) return
      this.reconcile(this.applying ?? this.options)
      changed()
    })
    group.replace(input)
    return group
  }

  reconcile(options: EditorConfigurationOptions, apply?: ApplyConfiguration): void {
    if (this.disposed) return
    this.pending = { options, apply }
    if (!this.applying) this.runLifecycle(() => undefined)
  }

  runLifecycle(run: () => void): void {
    if (this.applying) return run()
    this.applying = this.options
    try {
      run()
      while (this.pending) this.applyNext(this.pending)
    } finally {
      this.applying = null
      this.pending = null
    }
  }

  private applyNext(request: Reconfiguration): void {
    this.pending = null
    this.applying = request.options
    const reconcilePlugins = () => this.applyPlugins(request.options)
    if (request.apply) request.apply(request.options, reconcilePlugins)
    else reconcilePlugins()
  }

  private applyPlugins(options: EditorConfigurationOptions): void {
    if (this.disposed) return
    const explicit = flattenPlugins(options.plugins)
    const previousExplicit = this.options.plugins ?? []
    if (!this.dirty && samePlugins(explicit, previousExplicit)) return

    this.dirty = false
    const requests = new PluginRequests()
    requests.add(explicit, 'plugins')
    for (const group of this.groups) requests.add(group.plugins, group.name)
    const { selected: next, diagnostics, order } = requests.resolve()
    const retained = new Map<string, ActivePlugin>()
    for (const [name, descriptor] of next) {
      const prior = this.active.get(name)
      if (!prior) continue
      if (
        descriptor !== prior.descriptor &&
        !descriptor.reconfigure(prior.plugin, prior.descriptor)
      )
        continue
      retained.set(name, { descriptor, plugin: prior.plugin })
    }

    this.options = { plugins: explicit }
    this.active = retained
    if (retained.size !== next.size) {
      const keep = new Set(Array.from(retained.values(), (entry) => entry.plugin))
      const kept = this.installed.filter((plugin) => keep.has(plugin) || requests.plain.has(plugin))
      if (kept.length !== this.installed.length) this.host.setPlugins(kept)
    }
    try {
      for (const [name, descriptor] of next) {
        if (retained.has(name)) continue
        retained.set(name, { descriptor, plugin: descriptor.create() })
      }
    } finally {
      this.dirty ||= retained.size !== next.size
      this.installed = resolvedPlugins(retained, order)
      this.host.setPlugins(this.installed)
    }
    this.reportConflicts(diagnostics)
  }

  private reportConflicts(diagnostics: EditorDiagnostic[]): void {
    const previous = this.conflicts
    this.conflicts = diagnostics
    for (const issue of diagnostics) {
      if (previous.some((report) => report.plugin === issue.plugin)) continue
      if (this.onDiagnostic) this.onDiagnostic(issue)
      else console.warn('[Singapore]', issue)
    }
  }

  dispose(): void {
    this.disposed = true
    this.pending = null
    this.options = {}
    this.conflicts = []
    this.installed = []
    this.active.clear()
    for (const group of this.groups) group.detach()
    this.groups.clear()
    this.host.dispose()
  }

  setPlugins(plugins: readonly EditorPlugin[]): void {
    const current = this.pending?.options ?? this.applying ?? this.options
    this.reconcile({ ...current, plugins }, this.pending?.apply)
  }

  removePlugin(plugin: EditorPlugin): boolean {
    const retained = Array.from(this.groups).some((group) => group.plugins.includes(plugin))
    const removed = this.host.removePlugin(plugin, retained)
    const explicit = this.options.plugins ?? []
    const plugins = explicit.filter((entry) => entry !== plugin)
    if (plugins.length !== explicit.length) {
      this.setPlugins(plugins)
      return true
    }

    if (!removed) return false
    for (const [name, entry] of this.active) {
      if (entry.plugin !== plugin) continue
      this.active.delete(name)
      this.dirty = true
    }
    return true
  }
}

function resolvedPlugins(
  active: ReadonlyMap<string, ActivePlugin>,
  order: readonly (EditorPlugin | string)[],
): readonly EditorPlugin[] {
  const result: EditorPlugin[] = []
  for (const entry of order) {
    const plugin = typeof entry === 'string' ? active.get(entry)?.plugin : entry
    if (plugin) result.push(plugin)
  }
  return result
}

function samePlugins(left: readonly EditorPlugin[], right: readonly EditorPlugin[]): boolean {
  return (
    left === right ||
    (left.length === right.length && left.every((plugin, index) => plugin === right[index]))
  )
}
