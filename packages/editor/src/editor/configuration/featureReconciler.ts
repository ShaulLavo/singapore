import type { EditorPlugin, EditorPluginHost } from '../../plugins'
import type { EditorFeature } from '../types'
import type { EditorConfigurationOptions } from './editorConfiguration'

type ActiveFeature = {
  readonly descriptor: EditorFeature
  readonly plugin: EditorPlugin
}

type ApplyConfiguration = (
  options: EditorConfigurationOptions,
  reconcileFeatures: () => void,
) => void

type Reconfiguration = {
  readonly options: EditorConfigurationOptions
  readonly apply?: ApplyConfiguration
}

export class EditorFeatureReconciler {
  private active = new Map<string, ActiveFeature>()
  private options: EditorConfigurationOptions = {}
  private applying: EditorConfigurationOptions | null = null
  private pending: Reconfiguration | null = null
  private disposed = false
  private dirty = false

  constructor(private readonly host: EditorPluginHost) {}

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
    const reconcileFeatures = () => this.applyFeatures(request.options)
    if (request.apply) request.apply(request.options, reconcileFeatures)
    else reconcileFeatures()
  }

  private applyFeatures(options: EditorConfigurationOptions): void {
    if (this.disposed) return
    const explicit = options.plugins ?? []
    const previousExplicit = this.options.plugins ?? []
    if (
      !this.dirty &&
      options.kit === this.options.kit &&
      options.features === this.options.features &&
      samePlugins(explicit, previousExplicit)
    )
      return

    this.dirty = false
    const next = desiredFeatures(options, explicit)
    const retained = new Map<string, ActiveFeature>()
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

    const keptExplicit = previousExplicit.filter((plugin) => explicit.includes(plugin))
    const removing =
      retained.size !== this.active.size || keptExplicit.length !== previousExplicit.length
    this.options = { kit: options.kit, features: options.features, plugins: explicit.slice() }
    this.active = retained
    if (removing && retained.size !== next.size)
      this.host.setPlugins(resolvedPlugins(retained, keptExplicit))
    try {
      for (const [name, descriptor] of next) {
        if (retained.has(name)) continue
        retained.set(name, { descriptor, plugin: createFeaturePlugin(descriptor) })
      }
    } finally {
      this.dirty = retained.size !== next.size
      this.host.setPlugins(resolvedPlugins(retained, explicit))
    }
  }

  dispose(): void {
    this.disposed = true
    this.pending = null
    this.options = {}
    this.active.clear()
    this.host.dispose()
  }

  setPlugins(plugins: readonly EditorPlugin[]): void {
    const current = this.pending?.options ?? this.applying ?? this.options
    this.reconcile({ ...current, plugins }, this.pending?.apply)
  }

  removePlugin(plugin: EditorPlugin): boolean {
    if (!this.host.removePlugin(plugin)) return false

    const explicit = this.options.plugins ?? []
    const plugins = explicit.filter((entry) => entry !== plugin)
    if (plugins.length !== explicit.length) {
      this.setPlugins(plugins)
      return true
    }

    for (const [name, entry] of this.active) {
      if (entry.plugin !== plugin) continue
      this.active.delete(name)
      this.dirty = true
    }
    return true
  }
}

function desiredFeatures(
  { kit, features }: EditorConfigurationOptions,
  plugins: readonly EditorPlugin[],
): Map<string, EditorFeature> {
  const desired = new Map<string, EditorFeature>()
  for (const feature of kit?.features ?? []) desired.set(feature.name, feature)
  for (const feature of features ?? []) desired.set(feature.name, feature)
  for (const plugin of plugins) {
    if (plugin.name !== undefined) desired.delete(plugin.name)
  }
  return desired
}

function resolvedPlugins(
  features: ReadonlyMap<string, ActiveFeature>,
  explicit: readonly EditorPlugin[],
): readonly EditorPlugin[] {
  return Array.from(features.values(), ({ plugin }) => plugin).concat(explicit)
}

function createFeaturePlugin(descriptor: EditorFeature): EditorPlugin {
  const plugin = descriptor.create()
  if (plugin.name === descriptor.name) return plugin
  throw new TypeError(`Feature "${descriptor.name}" must create a plugin with the same name`)
}

function samePlugins(left: readonly EditorPlugin[], right: readonly EditorPlugin[]): boolean {
  return (
    left === right ||
    (left.length === right.length && left.every((plugin, index) => plugin === right[index]))
  )
}
