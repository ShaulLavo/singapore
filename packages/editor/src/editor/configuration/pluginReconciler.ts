import type { EditorDisposable } from '@singapore-editor/core'
import { flattenPlugins, PluginGroup, type PluginRegistration } from './pluginGroup'
import { PluginRequests, repeatsFailedRequest, type PluginRequest } from './pluginRequests'
import type { EditorPlugin, EditorPluginHost } from '../../plugins'
import type { PluginConflictDiagnostic, PluginFailureDiagnostic, PluginInput } from '../types'
import type { EditorConfigurationOptions } from './editorConfiguration'

type ActivePlugin = {
  readonly descriptor: PluginRequest
  readonly plugin: EditorPlugin
}

type PluginDiagnostic = PluginConflictDiagnostic | PluginFailureDiagnostic
type PluginHooks = {
  requireReadOnly(): EditorDisposable
  report(issue: PluginDiagnostic): void
  logFailure(name: string, phase: 'create' | 'update', error: unknown): void
}

type FailedPlugin = {
  readonly request: PluginRequest
  readonly issue: PluginFailureDiagnostic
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
  private readonly failures = new Map<string, FailedPlugin>()
  private readonly holds = new Map<string, EditorDisposable>()
  private issues: readonly PluginDiagnostic[] = []

  constructor(
    private readonly host: EditorPluginHost,
    private readonly hooks: PluginHooks,
  ) {}

  get diagnostics(): readonly PluginDiagnostic[] {
    return this.issues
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
    const requests = new PluginRequests((name, error) =>
      this.hooks.logFailure(name, 'update', error),
    )
    requests.add(explicit, 'plugins')
    for (const group of this.groups) requests.add(group.plugins, group.name)
    const { selected: next, diagnostics, order } = requests.resolve()
    // Take constraints before any setup or options watcher runs. Even a
    // conflict leaves the source protected until the last request is gone.
    for (const name of requests.readOnly) {
      if (!this.holds.has(name)) this.holds.set(name, this.hooks.requireReadOnly())
    }
    this.skipFailedRequests(next)
    const retained = this.reconfigure(next)
    this.options = { plugins: explicit }
    this.active = retained
    if (retained.size !== next.size) {
      const keep = new Set(Array.from(retained.values(), (entry) => entry.plugin))
      const kept = this.installed.filter((plugin) => keep.has(plugin) || requests.plain.has(plugin))
      if (kept.length !== this.installed.length) this.host.setPlugins(kept)
    }
    for (const [name, descriptor] of next) {
      if (retained.has(name) || this.failures.has(name)) continue
      this.create(descriptor)
    }
    this.installed = resolvedPlugins(retained, order)
    this.host.setPlugins(this.installed)
    this.releaseHolds(requests.readOnly)
    this.reportIssues(diagnostics)
  }

  private releaseHolds(keep?: ReadonlySet<string>) {
    for (const [name, hold] of this.holds) {
      if (keep?.has(name)) continue
      this.holds.delete(name)
      hold.dispose()
    }
  }

  private reconfigure(next: ReadonlyMap<string, PluginRequest>) {
    const retained = new Map<string, ActivePlugin>()
    for (const [name, descriptor] of next) {
      const prior = this.active.get(name)
      if (!prior) continue
      try {
        if (
          descriptor !== prior.descriptor &&
          !descriptor.reconfigure(prior.plugin, prior.descriptor)
        )
          continue
        retained.set(name, { descriptor, plugin: prior.plugin })
      } catch (error) {
        this.fail(descriptor, 'update')
        this.hooks.logFailure(name, 'update', error)
      }
    }
    return retained
  }

  private create(descriptor: PluginRequest) {
    const name = descriptor.name
    try {
      const plugin = descriptor.create(() => this.setupFailed(name))
      this.active.set(name, { descriptor, plugin })
    } catch (error) {
      this.fail(descriptor, 'create')
      this.hooks.logFailure(name, 'create', error)
    }
  }

  private setupFailed(name: string) {
    const entry = this.active.get(name)
    if (!entry || this.disposed) return
    this.fail(entry.descriptor, 'setup')
    // Let the host finish rolling back registrations before removing the plugin.
    this.dirty = true
    if (!this.pending) this.reconcile(this.applying ?? this.options)
  }

  private fail(request: PluginRequest, phase: PluginFailureDiagnostic['phase']) {
    this.failures.set(request.name, {
      request,
      issue: {
        code: 'PLUGIN_FAILED',
        plugin: request.name,
        phase,
        fix: 'Check the plugin and its options. Change the request or remove and add it again to retry.',
      },
    })
  }

  private skipFailedRequests(next: Map<string, PluginRequest>) {
    for (const [name, { request }] of this.failures) {
      const incoming = next.get(name)
      if (repeatsFailedRequest(incoming, request)) next.delete(name)
      else this.failures.delete(name)
    }
  }

  private reportIssues(conflicts: PluginConflictDiagnostic[]): void {
    const previous = this.issues
    const issues: PluginDiagnostic[] = conflicts.slice()
    for (const [name, failure] of this.failures) {
      if (!this.active.has(name)) issues.push(failure.issue)
    }
    this.issues = issues
    for (const issue of issues) {
      if (issue.code === 'PLUGIN_FAILED' && previous.includes(issue)) continue
      if (
        issue.code === 'PLUGIN_CONFLICT' &&
        previous.some((report) => report.code === issue.code && report.plugin === issue.plugin)
      )
        continue
      this.hooks.report(issue)
    }
  }

  dispose(): void {
    this.disposed = true
    this.pending = null
    this.options = {}
    this.issues = []
    this.failures.clear()
    this.installed = []
    this.active.clear()
    for (const group of this.groups) group.detach()
    this.groups.clear()
    try {
      this.host.dispose()
    } finally {
      this.releaseHolds()
    }
  }

  setPlugins(plugins: readonly EditorPlugin[]): void {
    const current = this.pending?.options ?? this.applying ?? this.options
    this.reconcile({ ...current, plugins }, this.pending?.apply)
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
