import type { EditorDisposable } from '@singapore-editor/core'
import { flattenPlugins, PluginGroup, type PluginRegistration } from './pluginGroup'
import { PluginRequests, repeatsFailedRequest, type PluginRequest } from './pluginRequests'
import type { EditorPlugin, EditorPluginHost } from '../../plugins'
import type { PluginConflictDiagnostic, PluginFailureDiagnostic, PluginInput } from '../types'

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

type ApplyConfiguration = (plugins: readonly EditorPlugin[], reconcilePlugins: () => void) => void

export class EditorPluginReconciler {
  private active = new Map<string, ActivePlugin>()
  private explicit: readonly EditorPlugin[] = []
  private applying = false
  private readonly pending: (() => void)[] = []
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
      this.refresh(changed)
    })
    group.replace(input)
    return group
  }

  reconcile(input: PluginInput, apply?: ApplyConfiguration): void {
    if (this.disposed) return
    const plugins = flattenPlugins(input)
    this.runLifecycle(() => this.applyNext(plugins, apply))
  }

  runLifecycle(run: () => void): void {
    if (this.disposed) return
    if (this.applying) {
      this.pending.push(run)
      return
    }
    this.applying = true
    try {
      run()
      // Each patch owns only its supplied keys, so a later patch cannot replace an earlier one.
      for (const pending of this.pending) pending()
    } finally {
      this.applying = false
      this.pending.length = 0
    }
  }

  private refresh(changed?: () => void): void {
    this.dirty = true
    this.runLifecycle(() => {
      if (!this.dirty) return
      this.applyNext(this.explicit)
      changed?.()
    })
  }

  private applyNext(plugins: readonly EditorPlugin[], apply?: ApplyConfiguration): void {
    const requests = this.preparePlugins(plugins)
    const reconcilePlugins = () => {
      if (requests && !this.disposed) this.applyPlugins(plugins, requests)
    }
    if (apply) apply(plugins, reconcilePlugins)
    else reconcilePlugins()
  }

  private preparePlugins(explicit: readonly EditorPlugin[]): PluginRequests | undefined {
    if (!this.dirty && samePlugins(explicit, this.explicit)) return

    this.dirty = false
    const requests = new PluginRequests((name, error) =>
      this.hooks.logFailure(name, 'update', error),
    )
    requests.add(explicit, 'plugins')
    for (const group of this.groups) requests.add(group.plugins, group.name)
    // Acquire incoming holds before a settings change can release the host's
    // preference. Release outgoing holds only after the new plugins are active.
    for (const name of requests.readOnly) {
      if (!this.holds.has(name)) this.holds.set(name, this.hooks.requireReadOnly())
    }
    return requests
  }

  private applyPlugins(explicit: readonly EditorPlugin[], requests: PluginRequests): void {
    const { selected: next, diagnostics, order } = requests.resolve()
    this.skipFailedRequests(next)
    const { retained, updates } = this.planUpdates(next)
    this.explicit = explicit
    this.active = retained
    // Retained watchers can claim capabilities released by removals and restarts.
    this.releaseExcept(requests.plain)
    this.runUpdates(updates)
    if (updates.size) this.releaseExcept(requests.plain)
    for (const [name, descriptor] of next) {
      if (retained.has(name) || this.failures.has(name)) continue
      this.create(descriptor)
    }
    this.installed = resolvedPlugins(retained, order)
    this.host.setPlugins(this.installed)
    this.releaseHolds(requests.readOnly)
    this.reportIssues(diagnostics)
  }

  private releaseExcept(plain: ReadonlySet<EditorPlugin>): void {
    const keep = new Set(plain)
    for (const entry of this.active.values()) keep.add(entry.plugin)
    const kept = this.installed.filter((plugin) => keep.has(plugin))
    if (kept.length === this.installed.length) return
    this.installed = kept
    this.host.setPlugins(kept)
  }

  private releaseHolds(keep?: ReadonlySet<string>) {
    for (const [name, hold] of this.holds) {
      if (keep?.has(name)) continue
      this.holds.delete(name)
      hold.dispose()
    }
  }

  private planUpdates(next: ReadonlyMap<string, PluginRequest>) {
    const retained = new Map<string, ActivePlugin>()
    const updates = new Map<PluginRequest, () => boolean>()
    for (const [name, descriptor] of next) {
      const prior = this.active.get(name)
      if (!prior) continue
      try {
        const plan =
          descriptor === prior.descriptor
            ? 'reuse'
            : descriptor.planUpdate(prior.plugin, prior.descriptor)
        if (plan === 'restart') continue
        if (typeof plan === 'function') updates.set(descriptor, plan)
        retained.set(name, { descriptor, plugin: prior.plugin })
      } catch (error) {
        this.fail(descriptor, 'update')
        this.hooks.logFailure(name, 'update', error)
      }
    }
    return { retained, updates }
  }

  private runUpdates(updates: ReadonlyMap<PluginRequest, () => boolean>): void {
    for (const [descriptor, update] of updates) {
      if (this.disposed) return
      try {
        if (update()) continue
      } catch (error) {
        this.fail(descriptor, 'update')
        this.hooks.logFailure(descriptor.name, 'update', error)
      }
      this.active.delete(descriptor.name)
    }
  }

  private create(descriptor: PluginRequest) {
    const name = descriptor.name
    try {
      const plugin = descriptor.create((phase = 'setup', error) =>
        this.installationFailed(name, phase, error),
      )
      this.active.set(name, { descriptor, plugin })
    } catch (error) {
      this.fail(descriptor, 'create')
      this.hooks.logFailure(name, 'create', error)
    }
  }

  private installationFailed(name: string, phase: 'setup' | 'update', error: unknown) {
    const entry = this.active.get(name)
    if (!entry || this.disposed) return
    this.fail(entry.descriptor, phase)
    if (phase === 'update') this.hooks.logFailure(name, phase, error)
    // Let the host finish rolling back registrations before removing the plugin.
    this.refresh()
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
    this.pending.length = 0
    this.explicit = []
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
