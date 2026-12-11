import { Editor, type EditorViewScope } from '@singapore-editor/dom'
import type { EditorDisposable } from '@singapore-editor/core'

import type { DiffPaneElements, DiffPaneState, DiffSplitLayout } from './browserTypes'
import { createDiffEditorOptions } from './editorOptions'
import type { DiffPane } from './diffPane'

export type MountedDiffSplit = EditorDisposable & DiffPaneState

export function mountDiffSplit(
  scope: EditorViewScope,
  pane: DiffPane,
  layout: DiffSplitLayout | undefined,
  isCurrent: () => boolean,
): MountedDiffSplit | null {
  const { container, scrollElement } = scope.view
  const document = container.ownerDocument
  const elements = {
    original: createPaneElement(document, 'original'),
    modified: createPaneElement(document, 'modified'),
  }
  const placeholder = document.createComment('Singapore diff editor')
  const hadFocus = scrollElement.contains(document.activeElement)
  let wrapper: HTMLElement | undefined
  let original: Editor | undefined
  let scroll: EditorDisposable | undefined
  let appearance: EditorDisposable | undefined
  let wrapping: EditorDisposable | undefined
  let mounted = false
  const canMount = () => isCurrent() && scrollElement.parentNode !== null
  const dispose = () => {
    const restoreFocus =
      elements.original.contains(document.activeElement) ||
      scrollElement.contains(document.activeElement)
    scroll?.dispose()
    original?.dispose()
    if (scrollElement.parentNode) {
      appearance?.dispose()
      placeholder.replaceWith(scrollElement)
    } else {
      placeholder.remove()
    }
    wrapper?.remove()
    elements.original.remove()
    elements.modified.remove()
    wrapping?.dispose()
    if (restoreFocus && scrollElement.isConnected) scope.editor.focus()
  }

  if (!canMount()) return null
  scrollElement.before(placeholder)
  try {
    wrapping = scope.suspendWordWrap()
    if (!canMount()) return null

    const rendered = layout?.renderPanes?.(elements)
    wrapper = prepareSplitWrapper(container, elements, rendered, canMount())
    if (!canMount()) return null
    if (wrapper && !wrapper.parentNode) container.append(wrapper)
    if (!canMount()) return null
    elements.modified.append(scrollElement)
    if (!canMount()) return null

    const originalAppearance = layout?.paneOptions?.original
    const snapshot = scope.view.getSnapshot()
    const diffOptions = createDiffEditorOptions()
    original = new Editor(elements.original, {
      ...diffOptions,
      theme: snapshot.theme ?? undefined,
      lineHeight: snapshot.metrics.rowHeight,
      tabSize: snapshot.tabSize,
      inputLabel: 'Original',
      ...originalAppearance,
      keymap: originalAppearance?.keymap ?? diffOptions.keymap,
      keymapContext: originalAppearance?.keymapContext ?? diffOptions.keymapContext,
      plugins: (originalAppearance?.plugins ?? []).concat(pane.plugin('singapore.diff.original')),
    })
    if (!canMount()) return null

    scroll = linkScroll(original, scope.editor)
    const modified = layout?.paneOptions?.modified
    if (modified) appearance = applyModifiedAppearance(scope, modified)
    if (hadFocus && canMount()) scope.editor.focus()
    if (!canMount()) return null

    mounted = true
    return { original, modified: scope.editor, elements, dispose }
  } finally {
    if (!mounted) dispose()
  }
}

function prepareSplitWrapper(
  container: HTMLElement,
  elements: DiffPaneElements,
  wrapper: HTMLElement | void,
  active: boolean,
): HTMLElement | undefined {
  if (wrapper?.contains(elements.original) && wrapper.contains(elements.modified))
    return wrapper.contains(container) ? undefined : wrapper
  if (!active) return
  if (wrapper) throw new Error('Diff split layout must contain both pane elements')

  if (elements.original.parentNode && elements.modified.parentNode) return
  if (elements.original.parentNode || elements.modified.parentNode)
    throw new Error('Diff split layout must attach both pane elements')
  const defaultWrapper = container.ownerDocument.createElement('div')
  defaultWrapper.className = 'editor-diff-layout'
  defaultWrapper.append(elements.original, elements.modified)
  return defaultWrapper
}

function createPaneElement(document: Document, side: keyof DiffPaneElements): HTMLElement {
  const element = document.createElement('div')
  element.className = 'editor-diff-pane'
  element.dataset.diffPane = side
  return element
}

function applyModifiedAppearance(
  scope: EditorViewScope,
  appearance: NonNullable<NonNullable<DiffSplitLayout['paneOptions']>['modified']>,
): EditorDisposable {
  const editor = scope.editor
  const getTheme = () => scope.view.getSnapshot().theme
  const { style } = scope.view.scrollElement
  const size = () => style.getPropertyValue('--editor-font-size')
  const family = () => style.getPropertyValue('--editor-font-family')
  const previousTheme = getTheme()
  const previousSize = size()
  const previousFamily = family()
  if (appearance.theme !== undefined) editor.setTheme(appearance.theme)
  if (appearance.fontSize !== undefined) editor.setFontSize(appearance.fontSize)
  if (appearance.fontFamily !== undefined) editor.setFontFamily(appearance.fontFamily)
  const appliedTheme = getTheme()
  const appliedSize = size()
  const appliedFamily = family()

  return {
    dispose() {
      if (appearance.theme !== undefined && getTheme() === appliedTheme)
        editor.setTheme(previousTheme)
      if (appearance.fontSize !== undefined && size() === appliedSize)
        editor.setFontSize(previousSize ? Number.parseFloat(previousSize) : undefined)
      if (appearance.fontFamily !== undefined && family() === appliedFamily)
        editor.setFontFamily(previousFamily || undefined)
    },
  }
}

function linkScroll(original: Editor, modified: Editor): EditorDisposable {
  let syncing = false
  const move = (target: Editor, top: number) => {
    if (syncing || target.getScrollPosition().top === top) return
    syncing = true
    try {
      target.setScrollPosition({ top })
    } finally {
      syncing = false
    }
  }
  const subscriptions = [
    original.onDidScroll(({ top }) => move(modified, top)),
    modified.onDidScroll(({ top }) => move(original, top)),
  ]
  return {
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose()
    },
  }
}
