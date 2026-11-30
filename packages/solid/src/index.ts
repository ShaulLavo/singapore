import {
  createEditorOptionSync,
  EDITOR_OPTION_DESCRIPTORS,
  type EditorControlledSelection,
  type EditorOptionSync,
  Editor,
  type EditorChangeHandler,
  type EditorCommandContext,
  type EditorDocumentMode,
  type EditorEditability,
  type EditorEditInput,
  type EditorEditOptions,
  type EditorKeymapOptions,
  type EditorOpenDocumentOptions,
  type EditorOptions,
  type EditorRangeDecoration,
  type EditorScrollMode,
  type EditorScrollPosition,
  type EditorSetSelectionOptions,
  type EditorSetTextOptions,
  type EditorState,
  type EditorSuspiciousCharactersOptions,
  type HiddenCharactersMode,
  type EditorContributionChange,
  type EditorPlugin,
  type EditorViewContributionUpdateKind,
  type EditorViewSnapshot,
} from '@singapore-editor/dom'

import type {
  EditorCommandId,
  TextReadSnapshot,
  EditorSyntaxLanguageId,
  EditorTheme,
} from '@singapore-editor/core'

import {
  batch,
  createEffect,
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

type SolidEditorDocumentFields = {
  readonly documentId?: string
  readonly documentMode?: EditorDocumentMode
  readonly languageId?: EditorSyntaxLanguageId | null
  readonly scrollPosition?: EditorScrollPosition
}

/**
 * The editor owns the text. `defaultText` is read when the document opens, that is on mount and
 * whenever `documentId` changes; later changes to it are ignored.
 */
export type SolidEditorUncontrolledDocument = SolidEditorDocumentFields & {
  readonly defaultText?: string
  readonly text?: never
}

/**
 * The source owns the text: each new `text` is applied to the editor as an edit. Pair it with
 * `onTextChange` for an editable editor. Every change then copies the whole text, so prefer
 * `defaultText` for anything but small documents and read-only views.
 */
export type SolidEditorControlledDocument = SolidEditorDocumentFields & {
  readonly text: string
  readonly defaultText?: never
}

export type SolidEditorDocument = SolidEditorUncontrolledDocument | SolidEditorControlledDocument

export type SolidEditorSelection = EditorControlledSelection

export type SolidEditorOptions = Omit<
  EditorOptions,
  | 'editability'
  | 'fontFamily'
  | 'fontSize'
  | 'gutterLeadingInset'
  | 'gutterScroll'
  | 'height'
  | 'hiddenCharacters'
  | 'keymap'
  | 'lineHeight'
  | 'maxHeight'
  | 'onChange'
  | 'rangeDecorations'
  | 'rowGap'
  | 'scrollMode'
  | 'suspiciousCharacters'
  | 'tabMovesFocus'
  | 'tabSize'
  | 'theme'
  | 'wordWrap'
> & {
  readonly document?: SolidEditorReactiveValue<SolidEditorDocument | null | undefined>
  readonly editability?: SolidEditorReactiveValue<EditorEditability | undefined>
  readonly fontFamily?: SolidEditorReactiveValue<string | undefined>
  readonly fontSize?: SolidEditorReactiveValue<number | undefined>
  readonly gutterLeadingInset?: SolidEditorReactiveValue<number | undefined>
  readonly gutterScroll?: SolidEditorReactiveValue<EditorOptions['gutterScroll']>
  readonly height?: SolidEditorReactiveValue<EditorOptions['height']>
  readonly theme?: SolidEditorReactiveValue<EditorTheme | null | undefined>
  readonly hiddenCharacters?: SolidEditorReactiveValue<HiddenCharactersMode | undefined>
  readonly keymap?: SolidEditorReactiveValue<EditorKeymapOptions | undefined>
  readonly lineHeight?: SolidEditorReactiveValue<number | undefined>
  readonly maxHeight?: SolidEditorReactiveValue<number | undefined>
  readonly rangeDecorations?: SolidEditorReactiveValue<readonly EditorRangeDecoration[] | undefined>
  readonly rowGap?: SolidEditorReactiveValue<number | undefined>
  /** @deprecated Use `height`. Explicit height takes precedence. */
  readonly scrollMode?: SolidEditorReactiveValue<EditorScrollMode | undefined>
  readonly selection?: SolidEditorReactiveValue<SolidEditorSelection | null | undefined>
  readonly scrollPosition?: SolidEditorReactiveValue<EditorScrollPosition | null | undefined>
  readonly suspiciousCharacters?: SolidEditorReactiveValue<
    EditorSuspiciousCharactersOptions | undefined
  >
  readonly tabMovesFocus?: SolidEditorReactiveValue<boolean | undefined>
  readonly tabSize?: SolidEditorReactiveValue<number | undefined>
  readonly wordWrap?: SolidEditorReactiveValue<boolean | undefined>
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

const NO_DOCUMENT = Symbol('no-document')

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
  const documentState = createDocumentState()
  const optionSync = createEditorOptionSync()

  let lifecycle: 'pending' | 'ready' | 'disposed' = 'pending'
  let pendingHost: HTMLElement | null = null

  const dispose = (): void => {
    pendingHost = null
    disposeEditor(runtime)
    fullText.clear()
    documentState.clear()
    optionSync.reset()
  }

  const mount = (element: HTMLElement): void => {
    if (lifecycle === 'disposed') return
    if (lifecycle === 'pending') {
      pendingHost = element
      return
    }
    dispose()
    mountEditor(element, options, runtime, documentState, optionSync)
  }

  onMount(() => {
    lifecycle = 'ready'
    if (pendingHost) mount(pendingHost)
  })
  createReactiveEffects(options, runtime, documentState, optionSync)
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
  documentState: SolidEditorDocumentState,
  optionSync: EditorOptionSync,
): void {
  const instance = new Editor(element, createConstructorOptions(options, runtime, documentState))

  batch(() => {
    runtime.setEditor(instance)
    runtime.setState(instance.getState())
    runtime.setTextSnapshot(instance.getTextSnapshot())
  })

  untrack(() => {
    syncDocument(instance, readReactive(options.document), documentState)
    for (const descriptor of EDITOR_OPTION_DESCRIPTORS) {
      optionSync.apply(instance, descriptor, controlledOptionInput(options, descriptor))
    }
  })
}

function createConstructorOptions(
  options: SolidEditorOptions,
  runtime: SolidEditorRuntime,
  documentState: SolidEditorDocumentState,
): EditorOptions {
  const {
    document: _document,
    editability,
    fontFamily,
    fontSize,
    gutterLeadingInset,
    gutterScroll,
    height,
    hiddenCharacters,
    keymap,
    lineHeight,
    maxHeight,
    onChange,
    onTextChange,
    plugins,
    rangeDecorations,
    rowGap,
    scrollMode,
    scrollPosition: _scrollPosition,
    selection: _selection,
    suspiciousCharacters,
    tabMovesFocus,
    tabSize,
    theme,
    wordWrap,
    ...constructorOptions
  } = options

  return untrack((): EditorOptions => ({
    ...constructorOptions,
    editability: readReactive(editability),
    fontFamily: readReactive(fontFamily),
    fontSize: readReactive(fontSize),
    gutterLeadingInset: readReactive(gutterLeadingInset),
    gutterScroll: readReactive(gutterScroll),
    height: readReactive(height),
    hiddenCharacters: readReactive(hiddenCharacters),
    keymap: readReactive(keymap),
    lineHeight: readReactive(lineHeight),
    maxHeight: readReactive(maxHeight),
    rangeDecorations: readReactive(rangeDecorations),
    rowGap: readReactive(rowGap),
    scrollMode: readReactive(scrollMode),
    suspiciousCharacters: readReactive(suspiciousCharacters),
    tabMovesFocus: readReactive(tabMovesFocus),
    tabSize: readReactive(tabSize),
    theme: readReactive(theme) ?? undefined,
    wordWrap: readReactive(wordWrap),
    plugins: [createSolidSyncPlugin(runtime)].concat(plugins ?? []),
    onChange: (state, change) => {
      syncChange(runtime, state, change)
      reportTextChange(runtime, options, onTextChange, documentState, change)
      onChange?.(state, change)
    },
  }))
}

function createReactiveEffects(
  options: SolidEditorOptions,
  runtime: SolidEditorRuntime,
  documentState: SolidEditorDocumentState,
  optionSync: EditorOptionSync,
): void {
  createEffect(() =>
    syncDocument(runtime.getEditor(), readReactive(options.document), documentState),
  )
  // One effect per descriptor, so each option tracks only the source it was given.
  for (const descriptor of EDITOR_OPTION_DESCRIPTORS) {
    createEffect(() =>
      optionSync.apply(runtime.getEditor(), descriptor, controlledOptionInput(options, descriptor)),
    )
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

function syncDocument(
  editor: Editor | null,
  document: SolidEditorDocument | null | undefined,
  state: SolidEditorDocumentState,
): void {
  if (!editor) return

  const key = documentKey(document)
  if (key !== state.key()) {
    state.setKey(key)
    state.applyDocumentText(() => openDocument(editor, document, state))
    return
  }

  if (!document || document.text === undefined) return
  if (document.text === state.knownText()) return

  const text = document.text
  state.setKnownText(text)
  state.applyDocumentText(() =>
    editor.syncText(text, {
      documentMode: document.documentMode,
      languageId: document.languageId,
    }),
  )
}

function openDocument(
  editor: Editor,
  document: SolidEditorDocument | null | undefined,
  state: SolidEditorDocumentState,
): void {
  if (!document) {
    state.setKnownText(null)
    editor.clearDocument()
    return
  }

  const text = document.text ?? document.defaultText ?? ''
  state.setKnownText(text)
  editor.openDocument({
    documentId: document.documentId,
    documentMode: document.documentMode,
    languageId: document.languageId,
    scrollPosition: document.scrollPosition,
    text,
  })
}

function reportTextChange(
  runtime: SolidEditorRuntime,
  options: SolidEditorOptions,
  onTextChange: ((text: string) => void) | undefined,
  state: SolidEditorDocumentState,
  change: Parameters<EditorChangeHandler>[1],
): void {
  if (state.applyingDocumentText()) return
  if (change && change.edits.length === 0) return

  if (!onTextChange) {
    if (change) warnUnheardControlledEdit(options, state)
    return
  }

  const editor = runtime.getEditor()
  if (!editor) return
  const text = editor.materializeFullText()
  // A change without edits, such as an editability switch, can leave the text as it was.
  if (text === state.knownText()) return

  state.setKnownText(text)
  onTextChange(text)
}

function warnUnheardControlledEdit(
  options: SolidEditorOptions,
  state: SolidEditorDocumentState,
): void {
  if (state.warnedUnheardTextEdit()) return
  if (untrack(() => readReactive(options.document))?.text === undefined) return

  state.markWarnedUnheardTextEdit()
  console.warn(
    '[singapore-editor/solid] The editor was edited while `document.text` controls it and no ' +
      '`onTextChange` is set. The next `text` will replace those edits. Pass `onTextChange`, ' +
      "use `defaultText`, or set `editability: 'readonly'`.",
  )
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
  documentState: SolidEditorDocumentState,
): SolidEditorCommands {
  return {
    focus: () => editor()?.focus(),
    openDocument: (document) => {
      documentState.setKey(documentKey(document))
      documentState.setKnownText(document.text ?? null)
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

type SolidEditorDocumentState = {
  key(): SolidEditorDocumentKey
  setKey(key: SolidEditorDocumentKey): void
  /** The text the editor is known to hold, or null when it was not read. */
  knownText(): string | null
  setKnownText(text: string | null): void
  /** True while the adapter itself writes `document.text` or `document.defaultText`. */
  applyingDocumentText(): boolean
  applyDocumentText(run: () => void): void
  warnedUnheardTextEdit(): boolean
  markWarnedUnheardTextEdit(): void
  clear(): void
}

type SolidEditorDocumentKey = string | typeof NO_DOCUMENT

function createDocumentState(): SolidEditorDocumentState {
  let key: SolidEditorDocumentKey = NO_DOCUMENT
  let knownText: string | null = null
  let applying = false
  let warned = false

  return {
    key: () => key,
    setKey: (nextKey) => {
      key = nextKey
    },
    knownText: () => knownText,
    setKnownText: (text) => {
      knownText = text
    },
    applyingDocumentText: () => applying,
    applyDocumentText: (run) => {
      const previous = applying
      applying = true
      try {
        run()
      } finally {
        applying = previous
      }
    },
    warnedUnheardTextEdit: () => warned,
    markWarnedUnheardTextEdit: () => {
      warned = true
    },
    clear: () => {
      key = NO_DOCUMENT
      knownText = null
    },
  }
}

function documentKey(document: SolidEditorDocument | null | undefined): SolidEditorDocumentKey {
  if (!document) return NO_DOCUMENT

  return `${document.documentId ?? ''}\u0000${document.documentMode ?? ''}`
}

function readReactive<T>(value: SolidEditorReactiveValue<T> | undefined): T | undefined {
  if (typeof value !== 'function') return value

  return (value as Accessor<T>)()
}
