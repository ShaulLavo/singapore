import type { EditorDisposable } from '@singapore-editor/core'
import type { LanguageServerConnectionContext } from '@singapore-editor/lsp/editor'
import type { TypeScriptLspPluginOptions } from './types'

type Options = TypeScriptLspPluginOptions

function plainData(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function sameData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((value, i) => sameData(value, right[i]))
  if (!plainData(left) || !plainData(right)) return false
  const keys = Object.keys(left)
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameData(left[key], right[key]))
  )
}

const callbacks = new Set<keyof Options>([
  'onConnectionCreated',
  'onStatusChange',
  'onDiagnostics',
  'onOpenDefinition',
  'onOpenReferences',
  'onApplyWorkspaceEdit',
  'getDiagnosticActions',
  'onRequestError',
  'onError',
])

export function sameOptions(left: Options, right: Options, live = false): boolean {
  if (left === right) return true
  if (left.workspace !== right.workspace || left.connectionProvider !== right.connectionProvider)
    return false
  if (left.documentSync?.controller !== right.documentSync?.controller) return false
  // Workspace edit support is negotiated when the client initializes.
  if (Boolean(left.onApplyWorkspaceEdit) !== Boolean(right.onApplyWorkspaceEdit)) return false
  const keys = new Set(Object.keys(left).concat(Object.keys(right)) as (keyof Options)[])
  for (const key of keys) {
    if (live && callbacks.has(key)) continue
    if (!sameData(left[key], right[key])) return false
  }
  return true
}

/** Each installation forwards events to its current host without replacing the worker. */
export class TypeScriptPluginOptions {
  private connection?: LanguageServerConnectionContext
  private registration?: EditorDisposable | void

  constructor(private current: Options) {}

  bind(): Options {
    const apply = this.current.onApplyWorkspaceEdit
    return {
      ...this.current,
      onConnectionCreated: (context) => this.connect(context),
      onStatusChange: (status) => this.current.onStatusChange?.(status),
      onDiagnostics: (summary) => this.current.onDiagnostics?.(summary),
      onOpenDefinition: (...args) => this.current.onOpenDefinition?.(...args),
      onOpenReferences: (result) => this.current.onOpenReferences?.(result),
      onApplyWorkspaceEdit:
        apply && ((request) => (this.current.onApplyWorkspaceEdit ?? apply)(request)),
      getDiagnosticActions: (context) => this.current.getDiagnosticActions?.(context) ?? [],
      onRequestError: (method, error) => this.current.onRequestError?.(method, error),
      onError: (error) => this.current.onError?.(error),
    }
  }

  update(next: Options): boolean {
    if (!sameOptions(this.current, next, true)) return false
    const previous = this.current
    this.current = next
    if (this.connection && previous.onConnectionCreated !== next.onConnectionCreated) {
      this.disconnectHost()
      this.registration = next.onConnectionCreated?.(this.connection)
    }
    return true
  }

  private connect(context: LanguageServerConnectionContext): EditorDisposable {
    this.connection = context
    this.registration = this.current.onConnectionCreated?.(context)
    return {
      dispose: () => {
        this.connection = undefined
        this.disconnectHost()
      },
    }
  }

  private disconnectHost() {
    const registration = this.registration
    this.registration = undefined
    registration?.dispose()
  }
}
