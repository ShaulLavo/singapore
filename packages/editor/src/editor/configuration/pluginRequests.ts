import type { EditorInternalPluginContext, EditorPlugin } from '../../plugins'
import type { PluginConflictDiagnostic } from '../types'

export type PluginFactory<Options extends object> = (
  ...args: Record<never, never> extends Options ? [options?: Options] : [options: Options]
) => EditorPlugin

type PluginFailure = (phase?: 'setup' | 'update', error?: unknown) => void
type PluginUpdate = 'reuse' | 'restart' | (() => boolean)

type Factory<Options extends object> = {
  readonly name: string
  readonly requiresReadOnly?: boolean | ((options: Readonly<Options>) => boolean)
  readonly create: (options: Options, onFailure: PluginFailure) => EditorPlugin
  /** A directly activatable request for callers outside the editor's plugin host. */
  readonly request?: (options: Options) => EditorPlugin
  readonly equals?: (left: Options, right: Options) => boolean
  readonly restart?: (next: Options, previous: Options) => boolean
  readonly reconfigure?: (plugin: EditorPlugin, next: Options, previous: Options) => boolean
}

export type PluginRequest = {
  readonly definition: object
  readonly options: object
  readonly requiresReadOnly: boolean
  readonly name: string
  create(onFailure: PluginFailure): EditorPlugin
  planUpdate(plugin: EditorPlugin, previous: PluginRequest): PluginUpdate
  readonly configured: boolean
  matches(other: PluginRequest): boolean
}

const requests = new WeakMap<EditorPlugin, PluginRequest>()
const dependencies = new WeakMap<EditorPlugin, readonly EditorPlugin[]>()

export function requestedHolds(plugins: readonly EditorPlugin[]): ReadonlySet<string> {
  const names = new Set<string>()
  const collect = (plugin: EditorPlugin) => {
    const request = requests.get(plugin)
    if (request?.requiresReadOnly) names.add(request.name)
  }
  for (const plugin of plugins) {
    collect(plugin)
    dependencies.get(plugin)?.forEach(collect)
  }
  return names
}

export function retainsDependencies(plugin: EditorPlugin, retained: ReadonlyMap<string, unknown>) {
  const required = dependencies.get(plugin)
  return !required || required.every((entry) => retained.has(requests.get(entry)!.name))
}

/** Factory requests share the editor's ownership pass. Other dependencies use host leases. */
export function pluginDependencies(plugin: EditorPlugin, uses: readonly EditorPlugin[] = []) {
  const shared = uses.flatMap((entry) =>
    requests.has(entry) ? [entry] : (dependencies.get(entry) ?? []),
  )
  if (!shared.length) return uses
  dependencies.set(plugin, shared)
  return uses.filter((entry) => !requests.has(entry))
}

function shallowEqual(left: object, right: object): boolean {
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every(
    (key) =>
      Object.hasOwn(right, key) && Object.is(Reflect.get(left, key), Reflect.get(right, key)),
  )
}

/** The value passed around by a host is inert. A view creates its own instance after resolving owners. */
export function createPluginFactory<Options extends object>(
  definition: Factory<Options>,
): PluginFactory<Options> {
  const { name, equals = shallowEqual, reconfigure, requiresReadOnly } = definition
  return (...[input]) => {
    const options = input ?? ({} as Options)
    const create = (onFailure: PluginFailure) => definition.create(options, onFailure)
    const plugin: EditorPlugin = definition.request?.(options) ?? {
      name,
      // A dependency installed through the low-level context has just one owner here.
      activate(context) {
        return (context as EditorInternalPluginContext).usePlugin(create(() => undefined))
      },
    }
    requests.set(plugin, {
      definition,
      name,
      requiresReadOnly:
        typeof requiresReadOnly === 'function'
          ? requiresReadOnly(options)
          : requiresReadOnly === true,
      create,
      planUpdate(plugin, previous) {
        if (previous.definition !== definition) return 'restart'
        const old = previous.options as Options
        if (equals(options, old)) return 'reuse'
        if (!reconfigure || definition.restart?.(options, old)) return 'restart'
        return () => reconfigure(plugin, options, old)
      },
      options,
      configured: Object.keys(options).length > 0,
      matches(other) {
        return definition === other.definition && equals(options, other.options as Options)
      },
    })
    return plugin
  }
}

/** A previously failing comparator must not make every subsequent render throw. */
export function repeatsFailedRequest(incoming: PluginRequest | undefined, failed: PluginRequest) {
  if (!incoming || incoming.definition !== failed.definition) return false
  if (incoming === failed) return true
  try {
    return shallowEqual(incoming.options, failed.options) || incoming.matches(failed)
  } catch {
    // The comparator cannot confirm a repeat. Try the new request in isolation.
    return false
  }
}

type Choice = {
  selected: PluginRequest
  readonly owners: string[]
  conflict: 'options' | 'comparison' | null
}

export class PluginRequests {
  readonly order: (EditorPlugin | string)[] = []
  readonly plain = new Set<EditorPlugin>()
  readonly readOnly = new Set<string>()
  private readonly choices = new Map<string, Choice>()

  constructor(private readonly onComparisonFailure: (name: string, error: unknown) => void) {}

  add(plugins: readonly EditorPlugin[], owner: string): void {
    for (const [index, plugin] of plugins.entries()) {
      const request = requests.get(plugin)
      if (request) this.choose(request, owner + '[' + index + ']')
      else if (!this.plain.has(plugin)) {
        const shared = dependencies.get(plugin)
        if (shared) this.add(shared, owner + '[' + index + '].uses')
        this.order.push(plugin)
        this.plain.add(plugin)
      }
    }
  }

  private choose(request: PluginRequest, owner: string): void {
    const name = request.name
    if (request.requiresReadOnly) this.readOnly.add(name)
    const choice = this.choices.get(name)
    if (!choice) {
      this.order.push(name)
      this.choices.set(name, { selected: request, owners: [owner], conflict: null })
      return
    }
    choice.owners.push(owner)
    if (choice.conflict) return
    const previous = choice.selected
    if (previous.definition !== request.definition) {
      choice.conflict = 'options'
      return
    }
    if (!request.configured) return
    try {
      if (previous.configured && !previous.matches(request)) choice.conflict = 'options'
    } catch (error) {
      choice.conflict = 'comparison'
      this.onComparisonFailure(name, error)
    }
    choice.selected = request
  }

  resolve() {
    const selected = new Map<string, PluginRequest>()
    const diagnostics: PluginConflictDiagnostic[] = []
    for (const [name, choice] of this.choices) {
      if (!choice.conflict) {
        selected.set(name, choice.selected)
        continue
      }
      diagnostics.push({
        code: 'PLUGIN_CONFLICT',
        plugin: name,
        owners: choice.owners,
        fix:
          choice.conflict === 'comparison'
            ? 'The plugin’s equals function threw. Fix the comparison or supply options in one place.'
            : 'Use one plugin definition and supply its options in one place. Other owners can request it without options.',
      })
    }
    return { diagnostics, order: this.order, selected }
  }
}
