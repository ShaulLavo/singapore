import {
  createBrowserDispatcher,
  createKeyContext,
  parseKeyContext,
  detectPlatform,
  type Binding,
  type BrowserDispatcher,
  type CommandHandler,
  type FocusNode,
  type HostedBrowserDispatcher,
  type HostedFocusNode,
  type KeyContextInit,
  type KeymapEntry,
} from '@shaulavo/hotkeys'
import type { EditorAnyCommandId } from '@singapore-editor/core'
import type { EditorCommandContext, PluginCommandDeclaration } from './commands'
import { pluginShortcuts, type ShortcutConflictDiagnostic } from '../keymap/pluginShortcuts'
import { editorKeymapBindings, type EditorKeymapOptions } from '../keymap/presets'

export type EditorKeymapContext = Readonly<Record<string, boolean>> & {
  readonly writable: boolean
  readonly hasSelection: boolean
  readonly tabFocusMode: boolean
  readonly inlineSuggestionVisible: boolean
}

export type EditorKeymapMetadata = {
  readonly mode?: 'full' | 'single_line' | 'diff'
  readonly extension?: string
}

export type EditorHotkeysHost = {
  readonly dispatcher: HostedBrowserDispatcher
  readonly node: FocusNode<KeyboardEvent>
}

export type EditorKeymapNodeOptions = {
  readonly element: Element
  readonly context: string | (() => KeyContextInit)
  readonly commands: Readonly<Record<string, CommandHandler<KeyboardEvent>>>
}

type EditorKeymapGroup = {
  readonly node: FocusNode<KeyboardEvent>
  readonly contexts: Set<() => KeyContextInit>
  readonly detach: () => void
}

export class EditorHotkeys {
  readonly host: EditorHotkeysHost
  readonly #ownedDispatcher: BrowserDispatcher | null = null
  private readonly detach: () => void
  private readonly handlers = new Map<EditorAnyCommandId, () => void>()
  private readonly groups = new Map<Element, EditorKeymapGroup>()
  private signature = ''
  private hostBindings: readonly KeymapEntry[] = []
  private pluginBindings: readonly Binding[] = []
  private conflicts: readonly ShortcutConflictDiagnostic[] = []
  private readonly prepareDefaults = (event?: Event): void => {
    if (this.signature) return
    if (event?.target && !event.composedPath().includes(this.options.target)) return
    this.setKeymap(undefined)
  }

  constructor(
    private readonly options: {
      readonly target: HTMLElement
      readonly hotkeys?: HostedBrowserDispatcher
      readonly parent?: HostedFocusNode
      readonly keymap?: EditorKeymapOptions
      readonly readContext: () => KeyContextInit
      readonly commands: readonly EditorAnyCommandId[]
      readonly reportConflict?: (issue: ShortcutConflictDiagnostic) => void
      readonly dispatch: (command: EditorAnyCommandId, context: EditorCommandContext) => boolean
    },
  ) {
    const dispatcher =
      options.hotkeys ??
      (this.#ownedDispatcher = createBrowserDispatcher({
        root: options.target.ownerDocument,
        beforeKey: this.prepareDefaults,
      }))
    const node = dispatcher.createNode({ parent: options.parent, readContext: options.readContext })
    this.host = { dispatcher, node }
    this.detach = dispatcher.attachElement(node, options.target)
    this.updateCommands(options.commands)
    if (options.keymap || options.hotkeys) {
      this.setKeymap(options.keymap)
      return
    }
    options.target.addEventListener('focusin', this.prepareDefaults, { once: true })
  }

  updateCommands(commands: readonly EditorAnyCommandId[]): void {
    const live = new Set(commands)
    for (const [command, remove] of this.handlers) {
      if (live.has(command)) continue
      remove()
      this.handlers.delete(command)
    }
    for (const command of commands) {
      if (this.handlers.has(command)) continue
      this.handlers.set(
        command,
        this.host.node.handle(command, ({ source }) =>
          this.options.dispatch(command, source ? { event: source } : {}),
        ),
      )
    }
  }

  setKeymap(options: EditorKeymapOptions | undefined): boolean {
    const signature = JSON.stringify(options ?? null)
    if (signature === this.signature) return false
    const changed = signature !== (this.signature || 'null')
    if (this.#ownedDispatcher) {
      const bindings = editorKeymapBindings(options, detectPlatform())
      this.installBindings(bindings, this.pluginBindings)
      this.hostBindings = bindings
    }
    this.signature = signature
    return changed
  }

  get diagnostics(): readonly ShortcutConflictDiagnostic[] {
    return this.conflicts
  }

  updatePluginShortcuts(commands: readonly PluginCommandDeclaration[]): void {
    // A hosted editor exposes declarations to the host, which owns its keymap.
    if (!this.#ownedDispatcher) return
    const { bindings, conflicts } = pluginShortcuts(commands, detectPlatform())
    const previous = this.conflicts
    if (this.signature && !sameBindings(this.pluginBindings, bindings))
      this.installBindings(this.hostBindings, bindings)
    this.pluginBindings = bindings
    this.conflicts = conflicts
    for (const issue of conflicts) {
      if (!previous.some((other) => sameConflict(other, issue)))
        this.options.reportConflict?.(issue)
    }
  }

  private installBindings(entries: readonly KeymapEntry[], plugins: readonly Binding[]) {
    this.#ownedDispatcher?.setKeymap(plugins.length ? entries.concat(plugins) : entries)
  }

  registerNode(options: EditorKeymapNodeOptions): { dispose: () => void } {
    // An attached widget can receive keys outside the editor's DOM subtree.
    this.prepareDefaults()
    const source = options.context
    const context = typeof source === 'string' ? parseKeyContext(source) : source
    const readContext = () => (typeof context === 'function' ? context() : context)
    let group = this.groups.get(options.element)
    if (!group) {
      const contexts = new Set<() => KeyContextInit>()
      const node = this.host.dispatcher.createNode({
        parent: this.host.node,
        readContext: () => combinedEditorKeymapContext(contexts),
      })
      group = {
        node,
        contexts,
        detach: this.host.dispatcher.attachElement(node, options.element),
      }
      this.groups.set(options.element, group)
    }
    group.contexts.add(readContext)
    const owned = group
    const removeHandlers = Object.entries(options.commands).map(([command, handler]) =>
      owned.node.handle(command, handler),
    )
    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        for (const remove of removeHandlers) remove()
        owned.contexts.delete(readContext)
        if (owned.contexts.size) return
        owned.detach()
        owned.node.remove()
        if (this.groups.get(options.element) === owned) this.groups.delete(options.element)
      },
    }
  }

  dispose(): void {
    this.options.target.removeEventListener('focusin', this.prepareDefaults)
    for (const group of this.groups.values()) {
      group.detach()
      group.node.remove()
    }
    this.groups.clear()
    this.detach()
    this.host.node.remove()
    for (const remove of this.handlers.values()) remove()
    this.handlers.clear()
    this.#ownedDispatcher?.dispose()
  }
}

function sameBindings(left: readonly Binding[], right: readonly Binding[]) {
  return (
    left.length === right.length &&
    left.every((entry, i) => entry.keys === right[i]?.keys && entry.command === right[i]?.command)
  )
}

function sameConflict(left: ShortcutConflictDiagnostic, right: ShortcutConflictDiagnostic) {
  return (
    left.shortcut === right.shortcut &&
    left.commands.length === right.commands.length &&
    left.commands.every((command, index) => command === right.commands[index])
  )
}

function combinedEditorKeymapContext(readers: ReadonlySet<() => KeyContextInit>): KeyContextInit {
  const contexts = Array.from(readers, (read) => createKeyContext(read()))
  return {
    identifiers: contexts.flatMap((context) => [...context.identifiers]),
    values: new Map(contexts.flatMap((context) => [...context.values])),
  }
}

/** Gives an independently mounted Editor widget its base bindings and an Editor parent. */
export function createEditorWidgetKeymap(element: HTMLElement) {
  const hotkeys = new EditorHotkeys({
    target: element,
    readContext: () => ({ identifiers: ['Editor'] }),
    commands: [],
    keymap: { packs: [] },
    dispatch: () => false,
  })
  return {
    registerKeymapNode: (options: EditorKeymapNodeOptions) => hotkeys.registerNode(options),
    dispose: () => hotkeys.dispose(),
  }
}
