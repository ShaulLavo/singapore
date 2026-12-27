import {
  createEditorOptionSync,
  createEditorDocumentOptionSync,
  type EditorBindingControlledDocument,
  type EditorBindingDocument,
  type EditorBindingLiveDocument,
  type EditorBindingUncontrolledDocument,
  type EditorDocumentOptionSync,
  EDITOR_OPTION_DESCRIPTORS,
  type EditorControlledSelection,
  type EditorOptionDescriptor,
  type EditorOptionSync,
  Editor,
  type EditorChangeHandler,
  type EditorCommandContext,
  type EditorEditInput,
  type EditorEditOptions,
  type EditorOpenDocumentOptions,
  type EditorOptions,
  type EditorScrollPosition,
  type EditorSetSelectionOptions,
  type EditorSetTextOptions,
  type EditorState,
  type HiddenCharactersMode,
  type EditorContributionChange,
  type EditorInitialPaintEvent,
  type EditorPlugin,
  EditorViewContributionUpdateKind,
  type EditorViewSnapshot,
} from '@singapore-editor/dom'

import {
  type EditorCommandId,
  type TextReadSnapshot,
  type TextSnapshot,
  type EditorTheme,
} from '@singapore-editor/core'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from 'react'
import { componentOptions, type EditorProps } from './component'

export { EditorComponent as Editor, type EditorProps }

function EditorComponent({ id, className, style, ...props }: EditorProps): ReactElement {
  const { ref } = useEditor(componentOptions(props))
  return <div ref={ref} id={id} className={className} style={style} />
}

/** Reads `defaultText` once when opening each document identity. */
export type ReactEditorUncontrolledDocument = EditorBindingUncontrolledDocument

/** Applies authoritative text incrementally and suppresses change echoes. */
export type ReactEditorControlledDocument = EditorBindingControlledDocument

/** Uses a session or a shared buffer and view for live text. */
export type ReactEditorLiveDocument = EditorBindingLiveDocument

export type ReactEditorDocument = EditorBindingDocument

export type ReactEditorSelection = EditorControlledSelection

export type ReactEditorOptions = Omit<
  EditorOptions,
  'hiddenCharacters' | 'onChange' | 'onInitialPaint' | 'theme'
> & {
  readonly document?: ReactEditorDocument | null | undefined
  readonly theme?: EditorTheme | null | undefined
  readonly hiddenCharacters?: HiddenCharactersMode | undefined
  readonly selection?: ReactEditorSelection | null | undefined
  readonly scrollPosition?: EditorScrollPosition | null | undefined
  readonly storeSync?: ReactEditorStoreSyncMode
  readonly onChange?: EditorChangeHandler
  /**
   * Receives the whole text after each change that did not come from `document.text` or
   * `document.defaultText`. Copies the document every time: O(document length) per change.
   */
  readonly onTextChange?: (text: string) => void
  readonly onInitialPaint?: (event: EditorInitialPaintEvent) => void
}

export type ReactEditorStoreSyncMode = 'full' | 'none'

export type ReactEditorCommands = {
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

export type ReactEditorStoreSnapshot = {
  readonly editor: Editor | null
  readonly state: EditorState | null
  readonly snapshot: EditorViewSnapshot | null
  readonly textSnapshot: TextReadSnapshot | null
  readonly lastChange: EditorContributionChange | null
  readonly updateKind: EditorViewContributionUpdateKind | null
}

export type ReactEditorSelector<T> = (snapshot: ReactEditorStoreSnapshot) => T
export type ReactEditorSelectorEquality<T> = (current: T, next: T) => boolean

/**
 * Ref callback that mounts the editor into an element. Destructure it first,
 * `const { ref } = controller` then `<div ref={ref} />`: the React Compiler reads
 * `ref={controller.ref}` as a ref access and rejects later render reads of the controller.
 * Relies on React 19 ref cleanups; React calls the returned function on detach.
 */
export type ReactEditorRef = (element: HTMLElement | null) => (() => void) | undefined

export type ReactEditorController = {
  /** Stable for the controller's lifetime. Pass it to the `ref` of the element that hosts the editor. */
  readonly ref: ReactEditorRef
  dispose(): void
  getEditor(): Editor | null
  getState(): EditorState | null
  getSnapshot(): EditorViewSnapshot | null
  getTextSnapshot(): TextSnapshot | null
  materializeFullText(): string
  getLastChange(): EditorContributionChange | null
  getUpdateKind(): EditorViewContributionUpdateKind | null
  useEditorInstance(): Editor | null
  useState(): EditorState | null
  useSnapshot(): EditorViewSnapshot | null
  useTextSnapshot(): TextReadSnapshot | null
  /** Re-renders with the whole text on every text revision: O(document length) each time. */
  useFullText(): string
  useLastChange(): EditorContributionChange | null
  useUpdateKind(): EditorViewContributionUpdateKind | null
  readonly commands: ReactEditorCommands
}

type ReactEditorStorePatch = Partial<ReactEditorStoreSnapshot>

type ReactEditorSelectorSubscription<T> = {
  selector: ReactEditorSelector<T>
  isEqual: ReactEditorSelectorEquality<T>
  value: T
  notify: (() => void) | null
}

type ReactEditorSnapshotEligibility = {
  readonly documentKey: string | null
  readonly snapshot: string | null
}

type ReactEditorControllerPrivate = ReactEditorController & {
  readonly [CONTROLLER_PRIVATE]: ReactEditorControllerImplementation
}

// Selectors can run during Fast Refresh before the controller's owner rerenders.
const CONTROLLER_PRIVATE = Symbol.for('@singapore-editor/react/controller-private')
const DOCUMENT_OPTION_NAMES = new Set(['rangeDecorations', 'selection', 'scrollPosition'])
const DOCUMENT_OPTIONS = EDITOR_OPTION_DESCRIPTORS.filter((descriptor) =>
  DOCUMENT_OPTION_NAMES.has(descriptor.name),
)
const useEditorLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

const selectEditor = (snapshot: ReactEditorStoreSnapshot): Editor | null => snapshot.editor
const selectState = (snapshot: ReactEditorStoreSnapshot): EditorState | null => snapshot.state
const selectSnapshot = (snapshot: ReactEditorStoreSnapshot): EditorViewSnapshot | null =>
  snapshot.snapshot
const selectTextSnapshot = (snapshot: ReactEditorStoreSnapshot): TextReadSnapshot | null =>
  snapshot.textSnapshot
const selectLastChange = (snapshot: ReactEditorStoreSnapshot): EditorContributionChange | null =>
  snapshot.lastChange
const selectUpdateKind = (
  snapshot: ReactEditorStoreSnapshot,
): EditorViewContributionUpdateKind | null => snapshot.updateKind

export function useEditor(options: ReactEditorOptions = {}): ReactEditorController {
  // Lazy state, not a lazily filled ref: render reads it, and refs are off-limits in render.
  const [held, setHeld] = useState(() => new ReactEditorControllerImplementation(options))
  const controller =
    held.constructor === ReactEditorControllerImplementation
      ? held
      : new ReactEditorControllerImplementation(options)
  if (controller !== held) setHeld(controller)

  controller.setOptions(options)
  useControlledOptionSync(controller, options)
  useEffect(() => {
    controller.retainReactOwner()
    return () => controller.scheduleReactDispose()
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- a new controller is made only when hot reload replaces the class, and setHeld keeps it from then on
  }, [controller])

  return controller
}

export function useEditorSelector<T>(
  controller: ReactEditorController,
  selector: ReactEditorSelector<T>,
  isEqual: ReactEditorSelectorEquality<T> = Object.is,
): T {
  const store = internalController(controller).store
  // Lazy state, not a lazily filled ref: render reads it, and refs are off-limits in render.
  const [held, setHeld] = useState(() => ({
    store,
    subscription: store.createSubscription(selector, isEqual),
  }))
  const subscription =
    held.store === store ? held.subscription : store.createSubscription(selector, isEqual)
  if (subscription !== held.subscription) setHeld({ store, subscription })

  store.refreshSubscription(subscription, selector, isEqual)

  const subscribe = useCallback(
    (notify: () => void) => store.subscribe(subscription, notify),
    [store, subscription],
  )
  const getSnapshot = useCallback(() => subscription.value, [subscription])

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** A controller hook bound to one selector, for the controller's `use*` members. */
function selectorHook<T>(
  controller: ReactEditorController,
  selector: ReactEditorSelector<T>,
): () => T {
  return function useControllerSelector() {
    return useEditorSelector(controller, selector)
  }
}

function fullTextHook(controller: ReactEditorController): () => string {
  return function useControllerFullText() {
    // Per hook, so the string is retained by this subscriber alone and released on unmount.
    const [selectFullText] = useState(createFullTextSelector)
    return useEditorSelector(controller, selectFullText)
  }
}

class ReactEditorControllerImplementation implements ReactEditorController {
  public readonly [CONTROLLER_PRIVATE] = this
  public readonly store = new ReactEditorStore()
  public readonly commands: ReactEditorCommands
  private readonly reactSyncPlugin: EditorPlugin
  private readonly documentState = createEditorDocumentOptionSync()
  private readonly optionSync: EditorOptionSync = createEditorOptionSync()
  private syncedSnapshotEligibility: ReactEditorSnapshotEligibility | null = null
  private requestedDocumentGeneration = 0
  private editorIncarnation = 0
  private mountedElement: HTMLElement | null = null
  private scheduledDisposeGeneration: number | null = null
  private nextDisposeGeneration = 0
  private suspendedStoreFields: ReactEditorStoreSnapshot | null = null
  private warnedUnheardTextEdit = false
  private options: ReactEditorOptions

  public constructor(options: ReactEditorOptions) {
    this.options = options
    this.reactSyncPlugin = createReactSyncPlugin(this)
    this.commands = createCommands(() => this.getEditor(), this.documentState)
  }

  // An arrow property so the identity stays fixed: a new ref callback would make React detach and
  // reattach it, which would rebuild the editor on every render.
  public readonly ref: ReactEditorRef = (element) => {
    // React 19 passes `null` only to refs that return no cleanup, so this never runs today.
    // TODO(react-18): React 18 ignores the cleanup and detaches with `null`; to support it, call
    // scheduleReactDispose() here and widen the peer range.
    if (!element) return undefined

    this.mount(element)
    return () => this.scheduleReactDispose()
  }

  private mount(element: HTMLElement): void {
    this.retainReactOwner()
    if (this.mountedElement === element && this.getEditor()) return

    this.store.batch(() => {
      this.disposeImmediately()
      this.mountedElement = element
      this.mountEditor(element)
    })
  }

  public dispose(): void {
    this.retainReactOwner()
    this.disposeImmediately()
  }

  public retainReactOwner(): void {
    this.scheduledDisposeGeneration = null
    this.resumeSuspendedEditor()
  }

  public scheduleReactDispose(): void {
    if (this.scheduledDisposeGeneration !== null) return

    this.nextDisposeGeneration += 1
    const generation = this.nextDisposeGeneration
    this.scheduledDisposeGeneration = generation
    this.suspendEditor()
    // @justification Waits out React's synchronous StrictMode unmount and remount; the generation
    // guard drops the disposal when the component came straight back.
    queueMicrotask(() => {
      if (this.scheduledDisposeGeneration !== generation) return

      this.scheduledDisposeGeneration = null
      this.disposeImmediately()
    })
  }

  private disposeImmediately(): void {
    this.store.batch(() => {
      this.editorIncarnation += 1
      this.suspendedStoreFields?.editor?.dispose()
      this.suspendedStoreFields = null
      disposeEditor(this.store)
      this.mountedElement = null
      this.documentState.clear()
      this.optionSync.reset()
      this.syncedSnapshotEligibility = null
    })
  }

  private suspendEditor(): void {
    const snapshot = this.store.read()
    if (!snapshot.editor) return

    this.suspendedStoreFields = snapshot
    this.store.update(createEmptyStoreSnapshot())
  }

  private resumeSuspendedEditor(): void {
    const suspended = this.suspendedStoreFields
    if (!suspended) return

    this.suspendedStoreFields = null
    this.store.update(suspended)
  }

  public setOptions(options: ReactEditorOptions): void {
    this.options = options
  }

  public getEditor(): Editor | null {
    return this.store.read().editor
  }

  public getState(): EditorState | null {
    return this.getEditor()?.getState() ?? null
  }

  public getSnapshot(): EditorViewSnapshot | null {
    return this.store.read().snapshot
  }

  public getTextSnapshot(): TextSnapshot | null {
    return this.getEditor()?.getTextSnapshot() ?? null
  }

  public materializeFullText(): string {
    return this.getEditor()?.materializeFullText() ?? ''
  }

  public getLastChange(): EditorContributionChange | null {
    return this.store.read().lastChange
  }

  public getUpdateKind(): EditorViewContributionUpdateKind | null {
    return this.store.read().updateKind
  }

  public readonly useEditorInstance: () => Editor | null = selectorHook(this, selectEditor)
  public readonly useState: () => EditorState | null = selectorHook(this, selectState)
  public readonly useSnapshot: () => EditorViewSnapshot | null = selectorHook(this, selectSnapshot)
  public readonly useTextSnapshot: () => TextReadSnapshot | null = selectorHook(
    this,
    selectTextSnapshot,
  )
  public readonly useFullText: () => string = fullTextHook(this)
  public readonly useLastChange: () => EditorContributionChange | null = selectorHook(
    this,
    selectLastChange,
  )
  public readonly useUpdateKind: () => EditorViewContributionUpdateKind | null = selectorHook(
    this,
    selectUpdateKind,
  )

  public syncDocumentOption(): void {
    const editor = this.getEditor()
    if (!editor) return

    this.syncSnapshotEligibility(editor)
    this.syncAuthoritativeDocument(editor)
  }

  public syncConfigurationOptions(): void {
    const editor = this.getEditor()
    if (!editor) return

    editor.reconfigure({
      ...this.options,
      plugins: editorPluginsForOptions(this.reactSyncPlugin, this.options),
    })
    // A saved paint can become eligible when its plugin is added.
    const pending = this.syncedSnapshotEligibility
    if (pending?.snapshot) editor.setSnapshot(pending.snapshot, pending.documentKey)
  }

  public syncDocumentControls(): void {
    this.applyControlledOptions(this.getEditor(), DOCUMENT_OPTIONS)
  }

  public syncSnapshot(
    snapshot: EditorViewSnapshot,
    kind: EditorViewContributionUpdateKind,
    change: EditorContributionChange | null,
  ): void {
    if (!this.shouldSyncStore()) return
    if (this.getEditor()?.getPresentationState() === 'provisional') return

    const patch = {
      snapshot,
      textSnapshot: snapshot.textSnapshot,
      lastChange: change,
      updateKind: kind,
      ...(kind === EditorViewContributionUpdateKind.selection
        ? { state: this.getEditor()?.getState() ?? null }
        : {}),
    } satisfies ReactEditorStorePatch

    this.store.update(patch)
  }

  public syncChange(state: EditorState, change: EditorContributionChange | null): void {
    if (!this.shouldSyncStore()) return

    this.store.update({
      state,
      textSnapshot: this.getEditor()?.getTextSnapshot() ?? null,
      lastChange: change,
    })
  }

  private mountEditor(element: HTMLElement): void {
    this.editorIncarnation += 1
    const editorIncarnation = this.editorIncarnation
    const instance = new Editor(element, this.createConstructorOptions(editorIncarnation))
    this.syncedSnapshotEligibility = snapshotEligibility(this.options)

    this.store.update({
      editor: instance,
      state: instance.getState(),
      textSnapshot: instance.getTextSnapshot(),
    })
    if (instance.getPresentationState() === 'provisional') this.clearPresentedSnapshot()
    this.syncMountedOptions(instance)
  }

  private createConstructorOptions(editorIncarnation: number): EditorOptions {
    const {
      document: _document,
      hiddenCharacters,
      onChange: _onChange,
      onInitialPaint: _onInitialPaint,
      onPresentationChange: _onPresentationChange,
      onTextChange: _onTextChange,
      plugins: _plugins,
      scrollPosition: _scrollPosition,
      selection: _selection,
      storeSync: _storeSync,
      theme,
      ...constructorOptions
    } = this.options

    return {
      ...constructorOptions,
      snapshot: snapshotEligibility(this.options).snapshot,
      hiddenCharacters,
      theme,
      plugins: editorPluginsForOptions(this.reactSyncPlugin, this.options),
      onChange: (state, change) => {
        this.syncChange(state, change)
        this.reportTextChange(change)
        this.options.onChange?.(state, change)
      },
      onInitialPaint: (event) => this.forwardInitialPaint(event, editorIncarnation),
      onPresentationChange: (state) => this.forwardPresentationChange(state, editorIncarnation),
    }
  }

  private reportTextChange(change: Parameters<EditorChangeHandler>[1]): void {
    if (this.documentState.applyingDocumentText()) return
    if (change && change.edits.length === 0) return

    const editor = this.getEditor()
    if (!editor || this.documentState.hasKnownSource(editor)) return

    const onTextChange = this.options.onTextChange
    if (!onTextChange) {
      this.documentState.setKnownText(null)
      if (change) this.warnUncontrolledEditOfControlledText()
      return
    }

    const text = editor.materializeFullText()
    const previous = this.documentState.knownText()
    this.documentState.setKnownText(text, editor.getTextSnapshot())
    if (text !== previous) onTextChange(text)
  }

  private warnUncontrolledEditOfControlledText(): void {
    if (this.warnedUnheardTextEdit) return
    if (this.options.document?.text === undefined) return

    this.warnedUnheardTextEdit = true
    console.warn(
      '[singapore-editor/react] The editor was edited while `document.text` controls it and no ' +
        '`onTextChange` is set. The next `text` will replace those edits. Pass `onTextChange`, ' +
        "use `defaultText`, or set `editability: 'readonly'`.",
    )
  }

  private forwardInitialPaint(event: EditorInitialPaintEvent, editorIncarnation: number): void {
    const documentGeneration = this.documentState.generation()
    const requestedDocumentKey = this.options.documentKey
    // @justification Defers delivery until the mount survives React's synchronous StrictMode
    // replay; the incarnation guard cancels disposed mounts, and no editor work is scheduled.
    queueMicrotask(() => {
      if (editorIncarnation !== this.editorIncarnation) return
      if (documentGeneration !== this.documentState.generation()) return
      if (requestedDocumentKey !== this.options.documentKey) return

      this.options.onInitialPaint?.(event)
    })
  }

  private syncMountedOptions(editor: Editor): void {
    this.syncAuthoritativeDocument(editor)
    this.applyControlledOptions(editor, DOCUMENT_OPTIONS)
  }

  private syncAuthoritativeDocument(editor: Editor): void {
    const document = this.options.documentKey === null ? null : this.options.document
    this.documentState.sync(editor, document)
  }

  private syncSnapshotEligibility(editor: Editor): void {
    const next = snapshotEligibility(this.options)
    const previous = this.syncedSnapshotEligibility
    if (previous?.documentKey === next.documentKey && previous.snapshot === next.snapshot) return

    if (previous && previous.documentKey !== next.documentKey) {
      this.requestedDocumentGeneration += 1
      editor.clearDocument()
      this.documentState.clear()
    }

    this.syncedSnapshotEligibility = next
    editor.setSnapshot(next.snapshot, next.documentKey)
  }

  private forwardPresentationChange(
    state: ReturnType<Editor['getPresentationState']>,
    editorIncarnation: number,
  ): void {
    if (state === 'provisional') this.clearPresentedSnapshot()
    const requestedDocumentKey = this.options.documentKey
    const requestedDocumentGeneration = this.requestedDocumentGeneration
    // @justification Defers the callback past StrictMode's synchronous replay; the incarnation,
    // document and state guards drop it when the editor moved on, and no editor work is scheduled.
    queueMicrotask(() => {
      if (editorIncarnation !== this.editorIncarnation) return
      if (requestedDocumentKey !== this.options.documentKey) return
      if (requestedDocumentGeneration !== this.requestedDocumentGeneration) return
      if (this.getEditor()?.getPresentationState() !== state) return

      this.options.onPresentationChange?.(state)
    })
  }

  private clearPresentedSnapshot(): void {
    this.store.update({ snapshot: null, updateKind: null })
  }

  private applyControlledOptions(
    editor: Editor | null,
    descriptors: readonly EditorOptionDescriptor[] = EDITOR_OPTION_DESCRIPTORS,
  ): void {
    for (const descriptor of descriptors) {
      this.optionSync.apply(
        editor,
        descriptor,
        descriptor.readInput((name) => this.options[name]),
      )
    }
  }

  private shouldSyncStore(): boolean {
    return reactEditorStoreSyncMode(this.options) === 'full'
  }
}

class ReactEditorStore {
  private snapshot = createEmptyStoreSnapshot()
  private readonly subscriptions = new Set<ReactEditorSelectorSubscription<unknown>>()
  private version = 0
  private batchDepth = 0
  private notifyAfterBatch = false

  public read(): ReactEditorStoreSnapshot {
    return this.snapshot
  }

  public update(patch: ReactEditorStorePatch): void {
    if (!hasStorePatchChange(this.snapshot, patch)) return

    this.snapshot = mergeStorePatch(this.snapshot, patch)
    this.version += 1
    this.queueNotify()
  }

  public batch<T>(run: () => T): T {
    this.batchDepth += 1
    try {
      return run()
    } finally {
      this.batchDepth -= 1
      this.flushBatchedNotify()
    }
  }

  public createSubscription<T>(
    selector: ReactEditorSelector<T>,
    isEqual: ReactEditorSelectorEquality<T>,
  ): ReactEditorSelectorSubscription<T> {
    return {
      selector,
      isEqual,
      value: selector(this.snapshot),
      notify: null,
    }
  }

  public refreshSubscription<T>(
    subscription: ReactEditorSelectorSubscription<T>,
    selector: ReactEditorSelector<T>,
    isEqual: ReactEditorSelectorEquality<T>,
  ): void {
    subscription.selector = selector
    subscription.isEqual = isEqual
    this.refreshSubscriptionValue(subscription)
  }

  public subscribe<T>(
    subscription: ReactEditorSelectorSubscription<T>,
    notify: () => void,
  ): () => void {
    subscription.notify = notify
    this.refreshSubscriptionValue(subscription)
    this.subscriptions.add(subscription as ReactEditorSelectorSubscription<unknown>)

    return () => {
      this.subscriptions.delete(subscription as ReactEditorSelectorSubscription<unknown>)
      subscription.notify = null
    }
  }

  private notify(): void {
    for (const subscription of this.subscriptions) {
      this.notifySubscription(subscription)
    }
  }

  private queueNotify(): void {
    if (this.batchDepth === 0) {
      this.notify()
      return
    }

    this.notifyAfterBatch = true
  }

  private flushBatchedNotify(): void {
    if (this.batchDepth > 0) return
    if (!this.notifyAfterBatch) return

    this.notifyAfterBatch = false
    this.notify()
  }

  private notifySubscription<T>(subscription: ReactEditorSelectorSubscription<T>): void {
    const nextValue = subscription.selector(this.snapshot)
    if (subscription.isEqual(subscription.value, nextValue)) return

    subscription.value = nextValue
    subscription.notify?.()
  }

  private refreshSubscriptionValue<T>(subscription: ReactEditorSelectorSubscription<T>): void {
    const nextValue = subscription.selector(this.snapshot)
    if (subscription.isEqual(subscription.value, nextValue)) return

    subscription.value = nextValue
  }
}

function useControlledOptionSync(
  controller: ReactEditorControllerImplementation,
  options: ReactEditorOptions,
): void {
  // Admission reads current appearance; document offsets wait until after attachment.
  useEditorLayoutEffect(() => controller.syncConfigurationOptions())
  useEditorLayoutEffect(
    () => controller.syncDocumentOption(),
    [
      controller,
      options.document,
      options.document?.text,
      options.document?.languageId,
      options.document?.filename,
      options.document?.viewportHighlight?.languageId,
      options.document?.viewportHighlight?.filename,
      options.document?.documentMode,
      options.documentKey,
      options.snapshot,
    ],
  )
  // Runs on every render because the descriptors, not a dependency list, decide what moved.
  useEditorLayoutEffect(() => controller.syncDocumentControls())
}

function snapshotEligibility(options: ReactEditorOptions): ReactEditorSnapshotEligibility {
  return {
    documentKey: options.documentKey ?? null,
    snapshot: options.documentKey === null ? null : (options.snapshot ?? null),
  }
}

function createReactSyncPlugin(controller: ReactEditorControllerImplementation): EditorPlugin {
  return {
    name: 'react-editor-sync',
    activate: (context) =>
      context.registerViewContribution({
        createContribution: () => ({
          update: (snapshot, kind, change) =>
            controller.syncSnapshot(snapshot, kind, change ?? null),
          dispose: () => undefined,
        }),
      }),
  }
}

function editorPluginsForOptions(
  reactSyncPlugin: EditorPlugin,
  options: ReactEditorOptions,
): readonly EditorPlugin[] {
  if (reactEditorStoreSyncMode(options) === 'none') return options.plugins ?? []

  return [reactSyncPlugin].concat(options.plugins ?? [])
}

function reactEditorStoreSyncMode(options: ReactEditorOptions): ReactEditorStoreSyncMode {
  return options.storeSync ?? 'full'
}

function disposeEditor(store: ReactEditorStore): void {
  const editor = store.read().editor
  editor?.dispose()
  store.update(createEmptyStoreSnapshot())
}

function createCommands(
  editor: () => Editor | null,
  documentState: EditorDocumentOptionSync,
): ReactEditorCommands {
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

function createEmptyStoreSnapshot(): ReactEditorStoreSnapshot {
  return {
    editor: null,
    state: null,
    snapshot: null,
    textSnapshot: null,
    lastChange: null,
    updateKind: null,
  }
}

/** Reads the captured revision whole, once per revision, keeping only the latest pair. */
function createFullTextSelector(): ReactEditorSelector<string> {
  let source: TextReadSnapshot | null = null
  let text = ''
  return (snapshot) => {
    if (snapshot.textSnapshot === source) return text

    source = snapshot.textSnapshot
    text = source ? source.readRange(0, source.length) : ''
    return text
  }
}

function mergeStorePatch(
  snapshot: ReactEditorStoreSnapshot,
  patch: ReactEditorStorePatch,
): ReactEditorStoreSnapshot {
  return {
    editor: patchValue(snapshot, patch, 'editor'),
    state: patchValue(snapshot, patch, 'state'),
    snapshot: patchValue(snapshot, patch, 'snapshot'),
    textSnapshot: patchValue(snapshot, patch, 'textSnapshot'),
    lastChange: patchValue(snapshot, patch, 'lastChange'),
    updateKind: patchValue(snapshot, patch, 'updateKind'),
  }
}

function patchValue<K extends keyof ReactEditorStoreSnapshot>(
  snapshot: ReactEditorStoreSnapshot,
  patch: ReactEditorStorePatch,
  key: K,
): ReactEditorStoreSnapshot[K] {
  if (Object.prototype.hasOwnProperty.call(patch, key)) {
    return patch[key] as ReactEditorStoreSnapshot[K]
  }
  return snapshot[key]
}

function hasStorePatchChange(
  snapshot: ReactEditorStoreSnapshot,
  patch: ReactEditorStorePatch,
): boolean {
  for (const key of Object.keys(patch) as (keyof ReactEditorStoreSnapshot)[]) {
    if (!Object.is(snapshot[key], patch[key])) return true
  }

  return false
}

function internalController(
  controller: ReactEditorController,
): ReactEditorControllerImplementation {
  return (controller as ReactEditorControllerPrivate)[CONTROLLER_PRIVATE]
}
