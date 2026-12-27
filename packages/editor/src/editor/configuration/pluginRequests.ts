import type { EditorInternalPluginContext, EditorPlugin } from '../../plugins'
import type { EditorDiagnostic, EditorFeature } from '../types'
import { defineEditorFeature } from './editorKit'

export type PluginFactory<Options extends object> = (
  ...args: Record<never, never> extends Options ? [options?: Options] : [options: Options]
) => EditorPlugin

type Factory<Options extends object> = {
  readonly name: string
  readonly create: (options: Options) => EditorPlugin
  readonly equals?: (left: Options, right: Options) => boolean
  readonly reconfigure?: (plugin: EditorPlugin, next: Options, previous: Options) => boolean
}

type Request = {
  readonly definition: object
  readonly options: object
  readonly descriptor: EditorFeature
  readonly configured: boolean
  matches(other: Request): boolean
}

const requests = new WeakMap<EditorPlugin, Request>()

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
  const { name, equals = shallowEqual, reconfigure } = definition
  const create = (options: Options) => definition.create(options)
  return (...[input]) => {
    const options = input ?? ({} as Options)
    const descriptor = defineEditorFeature({ name, create, equals, options, reconfigure })
    const plugin: EditorPlugin = {
      name,
      // A dependency installed through the low-level context has just one owner here.
      activate(context) {
        return (context as EditorInternalPluginContext).usePlugin(descriptor.create())
      },
    }
    requests.set(plugin, {
      definition,
      descriptor,
      options,
      configured: Object.keys(options).length > 0,
      matches(other) {
        return definition === other.definition && equals(options, other.options as Options)
      },
    })
    return plugin
  }
}

type Choice = {
  selected: Request
  readonly owners: string[]
  conflict: boolean
}

export class PluginRequests {
  readonly order: (EditorPlugin | string)[] = []
  readonly plain = new Set<EditorPlugin>()
  private readonly choices = new Map<string, Choice>()

  add(plugins: readonly EditorPlugin[], owner: string): void {
    for (const [index, plugin] of plugins.entries()) {
      const request = requests.get(plugin)
      if (request) this.choose(request, owner + '[' + index + ']')
      else if (!this.plain.has(plugin)) {
        this.order.push(plugin)
        this.plain.add(plugin)
      }
    }
  }

  private choose(request: Request, owner: string): void {
    const name = request.descriptor.name
    const choice = this.choices.get(name)
    if (!choice) {
      this.order.push(name)
      this.choices.set(name, { selected: request, owners: [owner], conflict: false })
      return
    }
    choice.owners.push(owner)
    const previous = choice.selected
    if (previous.definition !== request.definition) choice.conflict = true
    if (!request.configured) return
    if (previous.configured && !previous.matches(request)) choice.conflict = true
    choice.selected = request
  }

  resolve(features: Map<string, EditorFeature>) {
    for (const direct of this.plain) {
      if (direct.name !== undefined) features.delete(direct.name)
    }
    for (const name of this.choices.keys()) features.delete(name)
    const legacy: (string | EditorPlugin)[] = Array.from(features.keys())
    const diagnostics: EditorDiagnostic[] = []
    for (const [name, choice] of this.choices) {
      if (!choice.conflict) {
        features.set(name, choice.selected.descriptor)
        continue
      }
      features.delete(name)
      diagnostics.push({
        code: 'PLUGIN_CONFLICT',
        plugin: name,
        owners: choice.owners,
        fix: 'Use one plugin definition and supply its options in one place. Other owners can request it without options.',
      })
    }
    return { diagnostics, order: legacy.concat(this.order), features }
  }
}
