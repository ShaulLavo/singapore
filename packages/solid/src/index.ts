import {
  createEditorDocumentOptionSync,
  type EditorBindingControlledDocument,
  type EditorBindingDocument,
  type EditorBindingLiveDocument,
  type EditorBindingUncontrolledDocument,
  type EditorDocumentOptionSync,
  type EditorConfigurationOptions,
  EDITOR_OPTION_DESCRIPTORS,
  type EditorControlledSelection,
  Editor,
  type EditorChangeHandler,
  type EditorCommandContext,
  type EditorEditInput,
  type EditorEditOptions,
  type EditorOpenDocumentOptions,
  type EditorOptions,
  type EditorRangeDecoration,
  type EditorScrollPosition,
  type EditorSetSelectionOptions,
  type EditorSetTextOptions,
  type EditorState,
  type EditorContributionChange,
  type EditorPlugin,
  type EditorViewContributionUpdateKind,
  type EditorViewSnapshot,
} from '@singapore-editor/dom'

import type { EditorCommandId, TextReadSnapshot } from '@singapore-editor/core'

import {
  batch,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  onCleanup,
  onMount,
  untrack,
  type Accessor,
  type JSX,
} from 'solid-js'
import { Dynamic } from 'solid-js/web'
import { componentOptions, type EditorProps } from './component'

export { EditorComponent as Editor, type EditorProps }

function EditorComponent(props: EditorProps): JSX.Element {
  const { ref } = createEditor(componentOptions(props))
  return Dynamic({
    component: 'div',
    ref,
    get id() {
      return props.id
    },
    get class() {
      return props.class
    },
    get style() {
      return props.style
    },
  })
}

export type SolidEditorReactiveValue<T> = T | Accessor<T>

/** Reads `defaultText` once when opening each document identity. */
export type SolidEditorUncontrolledDocument = EditorBindingUncontrolledDocument

/** Applies authoritative text incrementally and suppresses change echoes. */
export type SolidEditorControlledDocument = EditorBindingControlledDocument

/** Uses a session or a shared buffer and view for live text. */
export type SolidEditorLiveDocument = EditorBindingLiveDocument

export type SolidEditorDocument = EditorBindingDocument

export type SolidEditorSelection = EditorControlledSelection

type SolidEditorConfiguration = {
  readonly [Name in keyof EditorConfigurationOptions]: SolidEditorReactiveValue<
    EditorConfigurationOptions[Name]
  >
}

export type SolidEditorOptions = Omit<
  EditorOptions,
  keyof EditorConfigurationOptions | 'onChange' | 'rangeDecorations'
> &
  SolidEditorConfiguration & {
    readonly document?: SolidEditorReactiveValue<SolidEditorDocument | null | undefined>
    readonly rangeDecorations?: SolidEditorReactiveValue<
      readonly EditorRangeDecoration[] | undefined
    >
    readonly selection?: SolidEditorReactiveValue<SolidEditorSelection | null | undefined>
    readonly scrollPosition?: SolidEditorReactiveValue<EditorScrollPosition | null | undefined>
    readonly onChange?: EditorChangeHandler
    /**
     * Receives the whole text after each change that did not come from `document.text` or
     * `document.defaultText`. Copies the document every time: O(document length) per change.
     */
    readonly onTextChange?: (text: string) => void
  }

export type SolidEditorCommands = {
  focus(): void
  openDocument(document: EditorOpenDocumentOptions): void
  setText(text: string, options?: EditorSetTextOptions): void
  edit(editOrEdits: EditorEditInput, options?: EditorEditOptions): void
  setSelection(anchor: number, head?: number, options?: EditorSetSelectionOptions): void
  setScrollPosition(scrollPosition: EditorScrollPosition): void
  dispatchCommand(command: EditorCommandId, context?: EditorCommandContext): boolean
  openFind(): boolean
  openFindReplace(): boolean
  closeFind(): boolean
  findNext(): boolean
  findPrevious(): boolean
  replaceOne(): boolean
  replaceAll(): boolean
  selectAllMatches(): boolean
}

export type SolidEditorController = {
  /** Pass as a JSX ref; creates the editor after Solid mounts and disposes it with its owner. */
  ref(element: HTMLElement): void
  editor: Accessor<Editor | null>
  state: Accessor<EditorState | null>
  snapshot: Accessor<EditorViewSnapshot | null>
  textSnapshot: Accessor<TextReadSnapshot | null>
  /** The whole text of the current revision: O(document length) on the first read of each one. */
  materializeFullText: Accessor<string>
  lastChange: Accessor<EditorContributionChange | null>
  updateKind: Accessor<EditorViewContributionUpdateKind | null>
  dispose(): void
  readonly commands: SolidEditorCommands
}

type SolidEditorRuntime = {
  readonly getEditor: Accessor<Editor | null>
  readonly setEditor: (editor: Editor | null) => void
  readonly setState: (state: EditorState | null) => void
  readonly setSnapshot: (snapshot: EditorViewSnapshot | null) => void
  readonly setTextSnapshot: (snapshot: TextReadSnapshot | null) => void
  readonly setLastChange: (change: EditorContributionChange | null) => void
  readonly setUpdateKind: (kind: EditorViewContributionUpdateKind | null) => void
}

const DOCUMENT_OPTIONS = EDITOR_OPTION_DESCRIPTORS.filter(
  ({ name }) => name === 'rangeDecorations' || name === 'selection' || name === 'scrollPosition',
)

export function createEditor(options: SolidEditorOptions = {}): SolidEditorController {
  const [editor, setEditor] = createSignal<Editor | null>(null)
  const [state, setState] = createSignal<EditorState | null>(null)
  const [snapshot, setSnapshot] = createSignal<EditorViewSnapshot | null>(null)
  const [textSnapshot, setTextSource] = createSignal<TextReadSnapshot | null>(null)
  const fullText = createLazyFullTextAccessor(textSnapshot)
  // Any new source — an edit, a replaced or closed document — ends the cached pair's revision.
  const setTextSnapshot = (next: TextReadSnapshot | null): void => {
    fullText.release(next)
    setTextSource(() => next)
  }
  const [lastChange, setLastChange] = createSignal<EditorContributionChange | null>(null)
  const [updateKind, setUpdateKind] = createSignal<EditorViewContributionUpdateKind | null>(null)
  const runtime = {
    getEditor: editor,
    setEditor,
    setState,
    setSnapshot,
    setTextSnapshot,
    setLastChange,
    setUpdateKind,
  } satisfies SolidEditorRuntime
  const configuration = bindConfigurationOptions(options, createSolidSyncPlugin(runtime))
  const documentState = createEditorDocumentOptionSync()
  let warnedUnheardTextEdit = false

  let lifecycle: 'pending' | 'ready' | 'disposed' = 'pending'
  let pendingHost: HTMLElement | null = null

  const dispose = (): void => {
    pendingHost = null
    disposeEditor(runtime)
    fullText.clear()
    documentState.clear()
  }

  const mount = (element: HTMLElement): void => {
    if (lifecycle === 'disposed') return
    if (lifecycle === 'pending') {
      pendingHost = element
      return
    }
    dispose()
    mountEditor(element, options, runtime, documentState, configuration.read, () => {
      if (warnedUnheardTextEdit) return
      warnedUnheardTextEdit = warnUnheardControlledEdit(options)
    })
  }

  onMount(() => {
    lifecycle = 'ready'
    if (pendingHost) mount(pendingHost)
    configuration.track()
    createReactiveEffects(options, runtime, documentState, configuration.read)
  })
  onCleanup(() => {
    lifecycle = 'disposed'
    dispose()
  })

  return {
    ref: mount,
    editor,
    state,
    snapshot,
    textSnapshot,
    materializeFullText: fullText.read,
    lastChange,
    updateKind,
    dispose,
    commands: createCommands(editor, documentState),
  }
}

type LazyFullTextAccessor = {
  readonly read: Accessor<string>
  readonly clear: () => void
  /** Drops the cached pair unless it belongs to `next`; never reads `next` itself. */
  readonly release: (next: TextReadSnapshot | null) => void
}

/** Holds at most the current source and its text, and lets go as soon as the source moves on. */
function createLazyFullTextAccessor(
  textSnapshot: Accessor<TextReadSnapshot | null>,
): LazyFullTextAccessor {
  let cachedSource: TextReadSnapshot | null = null
  let cachedText = ''

  const readWholeRevision = (): string => {
    const source = textSnapshot()
    if (source === cachedSource) return cachedText

    cachedSource = source
    cachedText = source ? source.readRange(0, source.length) : ''
    return cachedText
  }
  const clear = (): void => {
    cachedSource = null
    cachedText = ''
  }
  const release = (next: TextReadSnapshot | null): void => {
    if (next !== cachedSource) clear()
  }
  return { read: readWholeRevision, clear, release }
}

function mountEditor(
  element: HTMLElement,
  options: SolidEditorOptions,
  runtime: SolidEditorRuntime,
  documentState: EditorDocumentOptionSync,
  configuration: Accessor<EditorConfigurationOptions>,
  warnUnheardEdit: () => void,
): void {
  const instance = new Editor(
    element,
    createConstructorOptions(options, runtime, documentState, configuration, warnUnheardEdit),
  )

  batch(() => {
    runtime.setEditor(instance)
    runtime.setState(instance.getState())
    runtime.setTextSnapshot(instance.getTextSnapshot())
    // On remount, selection effects must see the document their offsets belong to.
    untrack(() => documentState.sync(instance, readReactive(options.document)))
  })

  untrack(() => applyDocumentControls(instance, options, documentState))
}

function applyDocumentControls(
  instance: Editor,
  options: SolidEditorOptions,
  documentState: EditorDocumentOptionSync,
): void {
  for (const descriptor of DOCUMENT_OPTIONS)
    documentState.applyControl(instance, descriptor, controlledOptionInput(options, descriptor))
}

function createConstructorOptions(
  options: SolidEditorOptions,
  runtime: SolidEditorRuntime,
  documentState: EditorDocumentOptionSync,
  configuration: Accessor<EditorConfigurationOptions>,
  warnUnheardEdit: () => void,
): EditorOptions {
  const {
    document: _document,
    detectIndentation: _detectIndentation,
    documentMode: _documentMode,
    folding: _folding,
    languageId: _languageId,
    editability: _editability,
    fontFamily: _fontFamily,
    fontSize: _fontSize,
    gutterLeadingInset: _gutterLeadingInset,
    gutterScroll: _gutterScroll,
    height: _height,
    hiddenCharacters: _hiddenCharacters,
    keymap: _keymap,
    lineHeight: _lineHeight,
    maxHeight: _maxHeight,
    onChange: _onChange,
    onTextChange: _onTextChange,
    kit: _kit,
    features: _features,
    plugins: _plugins,
    rangeDecorations,
    rowGap: _rowGap,
    scrollMode: _scrollMode,
    scrollPosition: _scrollPosition,
    selection: _selection,
    suspiciousCharacters: _suspiciousCharacters,
    tabMovesFocus: _tabMovesFocus,
    tabSize: _tabSize,
    theme: _theme,
    wordWrap: _wordWrap,
    ...constructorOptions
  } = options

  return untrack((): EditorOptions => ({
    ...constructorOptions,
    ...configuration(),
    rangeDecorations: readReactive(rangeDecorations),
    onChange: (state, change) => {
      documentState.noteChange(change)
      syncChange(runtime, state, change)
      reportTextChange(runtime, options, documentState, change, warnUnheardEdit)
      untrack(() => options.onChange)?.(state, change)
    },
  }))
}

const CONFIGURATION_KEYS = [
  'kit',
  'features',
  'plugins',
  'detectIndentation',
  'documentMode',
  'editability',
  'folding',
  'fontFamily',
  'fontSize',
  'gutterLeadingInset',
  'gutterScroll',
  'height',
  'hiddenCharacters',
  'keymap',
  'languageId',
  'lineHeight',
  'maxHeight',
  'rowGap',
  'scrollMode',
  'suspiciousCharacters',
  'tabMovesFocus',
  'tabSize',
  'theme',
  'wordWrap',
] satisfies readonly (keyof EditorConfigurationOptions)[]

type ResolvedConfiguration = {
  -readonly [Name in keyof EditorConfigurationOptions]: EditorConfigurationOptions[Name]
}

function bindConfigurationOptions(options: SolidEditorConfiguration, syncPlugin: EditorPlugin) {
  function bind<Name extends keyof EditorConfigurationOptions>(name: Name) {
    const input = () => readReactive<EditorConfigurationOptions[Name]>(options[name])
    let read = input
    return {
      track() {
        read = createMemo(input)
      },
      read(resolved: ResolvedConfiguration) {
        resolved[name] = read()
      },
    }
  }

  const bindings = CONFIGURATION_KEYS.map(bind)
  return {
    track() {
      for (const binding of bindings) binding.track()
    },
    read(): EditorConfigurationOptions {
      const resolved: ResolvedConfiguration = {}
      for (const binding of bindings) binding.read(resolved)
      resolved.plugins = [syncPlugin].concat(resolved.plugins ?? [])
      return resolved
    },
  }
}

function createReactiveEffects(
  options: SolidEditorOptions,
  runtime: SolidEditorRuntime,
  documentState: EditorDocumentOptionSync,
  configuration: Accessor<EditorConfigurationOptions>,
): void {
  const settings = createMemo(configuration)
  let applied: EditorConfigurationOptions | undefined
  const configure = (instance: Editor) => {
    const next = settings()
    if (applied === next) return
    applied = next
    untrack(() => instance.reconfigure(next))
  }
  createRenderEffect(() => {
    const instance = runtime.getEditor()
    if (instance) configure(instance)
  })
  createRenderEffect(() => {
    const instance = runtime.getEditor()
    if (!instance) return
    // A batch can invalidate the document first. Read the latest settings
    // before opening it, without subscribing this effect to settings changes.
    untrack(() => configure(instance))
    if (runtime.getEditor() !== instance) return
    documentState.sync(instance, readReactive(options.document))
    if (runtime.getEditor() !== instance) return
    untrack(() => applyDocumentControls(instance, options, documentState))
  })
  // Controls run after the render effects. Each tracks only its own accessor.
  for (const descriptor of DOCUMENT_OPTIONS) {
    createEffect(() => {
      const instance = runtime.getEditor()
      if (!instance) return
      // Read through reactive getters before leaving the tracked computation.
      const input = descriptor.validate(controlledOptionInput(options, descriptor))
      untrack(() => documentState.applyControl(instance, descriptor, input))
    })
  }
}

function controlledOptionInput(
  options: SolidEditorOptions,
  descriptor: (typeof EDITOR_OPTION_DESCRIPTORS)[number],
): unknown {
  return descriptor.readInput((name) =>
    readReactive(options[name] as SolidEditorReactiveValue<unknown>),
  )
}

function createSolidSyncPlugin(runtime: SolidEditorRuntime): EditorPlugin {
  return {
    name: 'solid-editor-sync',
    activate: (context) =>
      context.registerViewContribution({
        createContribution: () => ({
          update: (snapshot, kind, change) => syncSnapshot(runtime, snapshot, kind, change ?? null),
          dispose: () => undefined,
        }),
      }),
  }
}

function syncSnapshot(
  runtime: SolidEditorRuntime,
  snapshot: EditorViewSnapshot,
  kind: EditorViewContributionUpdateKind,
  change: EditorContributionChange | null,
): void {
  batch(() => {
    runtime.setSnapshot(snapshot)
    runtime.setTextSnapshot(snapshot.textSnapshot)
    runtime.setLastChange(change)
    runtime.setUpdateKind(kind)
  })
}

function syncChange(
  runtime: SolidEditorRuntime,
  state: EditorState,
  change: EditorContributionChange | null,
): void {
  const editor = runtime.getEditor()

  batch(() => {
    runtime.setState(state)
    runtime.setTextSnapshot(editor?.getTextSnapshot() ?? null)
    runtime.setLastChange(change)
  })
}

function reportTextChange(
  runtime: SolidEditorRuntime,
  options: Pick<SolidEditorOptions, 'onTextChange'>,
  state: EditorDocumentOptionSync,
  change: Parameters<EditorChangeHandler>[1],
  warnUnheardEdit: () => void,
): void {
  if (state.applyingDocumentText()) return
  if (change && change.edits.length === 0) return

  const editor = runtime.getEditor()
  if (!editor || state.hasKnownSource(editor)) return

  const onTextChange = untrack(() => options.onTextChange)
  if (!onTextChange) {
    state.setKnownText(null)
    if (change) warnUnheardEdit()
    return
  }

  const text = editor.materializeFullText()
  const previous = state.knownText()
  state.setKnownText(text, editor.getTextSnapshot())
  if (text !== previous) onTextChange(text)
}

function warnUnheardControlledEdit(options: SolidEditorOptions): boolean {
  if (untrack(() => readReactive(options.document))?.text === undefined) return false

  console.warn(
    '[singapore-editor/solid] The editor was edited while `document.text` controls it and no ' +
      '`onTextChange` is set. The next `text` will replace those edits. Pass `onTextChange`, ' +
      "use `defaultText`, or set `editability: 'readonly'`.",
  )
  return true
}

function disposeEditor(runtime: SolidEditorRuntime): void {
  const editor = runtime.getEditor()
  if (!editor) return

  editor.dispose()
  batch(() => {
    runtime.setEditor(null)
    runtime.setState(null)
    runtime.setSnapshot(null)
    runtime.setTextSnapshot(null)
    runtime.setLastChange(null)
    runtime.setUpdateKind(null)
  })
}

function createCommands(
  editor: Accessor<Editor | null>,
  documentState: EditorDocumentOptionSync,
): SolidEditorCommands {
  return {
    focus: () => editor()?.focus(),
    openDocument: (document) => {
      documentState.openImperatively(document)
      editor()?.openDocument(document)
    },
    setText: (text, options) => editor()?.setText(text, options),
    edit: (editOrEdits, options) => editor()?.edit(editOrEdits, options),
    setSelection: (anchor, head, options) => editor()?.setSelection(anchor, head, options),
    setScrollPosition: (scrollPosition) => editor()?.setScrollPosition(scrollPosition),
    dispatchCommand: (command, context) => editor()?.dispatchCommand(command, context) ?? false,
    openFind: () => editor()?.openFind() ?? false,
    openFindReplace: () => editor()?.openFindReplace() ?? false,
    closeFind: () => editor()?.closeFind() ?? false,
    findNext: () => editor()?.findNext() ?? false,
    findPrevious: () => editor()?.findPrevious() ?? false,
    replaceOne: () => editor()?.replaceOne() ?? false,
    replaceAll: () => editor()?.replaceAll() ?? false,
    selectAllMatches: () => editor()?.selectAllMatches() ?? false,
  }
}

function readReactive<T>(value: SolidEditorReactiveValue<T> | undefined): T | undefined {
  if (typeof value !== 'function') return value

  return (value as Accessor<T>)()
}
