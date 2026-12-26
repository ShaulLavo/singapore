import type { ResolvedSelection } from '@singapore-editor/core/internals'
import type { TouchMenuItem, TouchSelectionMenuOptions } from '../types'
import type { TouchSelectionAnchor } from './touchSelection'
import { TouchSelectionMenu } from './touchSelectionMenu'
import { TouchSelectionPhase } from './touchSelection'
import { ClipboardCommand, HistoryCommand } from './inputCommands'

type SelectionOffsets = Pick<ResolvedSelection, 'anchorOffset' | 'headOffset'>

export const TouchInputCommand = {
  ...ClipboardCommand,
  ...HistoryCommand,
  selectAll: 'selectAll',
} as const
export type TouchInputCommand = (typeof TouchInputCommand)[keyof typeof TouchInputCommand]
export type TouchInputCommandState = {
  readonly editable: boolean
  readonly canUndo: boolean
  readonly canRedo: boolean
}

type TouchSelectionActionsContext = {
  readonly element: HTMLElement
  selectionAnchor(): TouchSelectionAnchor | null
  selectionOffsets(): SelectionOffsets | null
  selectedText(): string
  inputCommandState(): TouchInputCommandState
  runInputCommand(command: TouchInputCommand): void | Promise<void>
}

export class TouchSelectionActions {
  readonly #menu: TouchSelectionMenu
  readonly #haptics: Navigator | undefined
  #snap: SelectionOffsets | null = null

  constructor(
    private readonly context: TouchSelectionActionsContext,
    private readonly options: TouchSelectionMenuOptions = {},
  ) {
    const { element, selectionAnchor } = context
    this.#haptics = options.haptics ? element.ownerDocument.defaultView?.navigator : undefined
    this.#menu = new TouchSelectionMenu(
      element,
      () => this.#items(),
      selectionAnchor,
      options.haptics,
    )
  }

  gesture(phase: TouchSelectionPhase, point?: TouchSelectionAnchor): void {
    if (phase === TouchSelectionPhase.cancel) {
      this.#menu.hide()
      this.#snap = null
      return
    }
    if (phase === TouchSelectionPhase.end) {
      this.#show(point)
      return
    }
    if (!this.#haptics?.vibrate) return
    const previous = this.#snap
    const next = this.context.selectionOffsets()
    this.#snap = next
    if (
      phase === TouchSelectionPhase.start ||
      previous?.anchorOffset !== next?.anchorOffset ||
      previous?.headOffset !== next?.headOffset
    ) {
      this.#tick()
    }
  }

  dispose(): void {
    this.#menu.dispose()
  }

  #tick(): void {
    // See browser-quirks.md#touch-haptic-availability for unsupported iOS gesture-time ticks.
    this.#haptics?.vibrate?.(8)
  }

  #show(point?: TouchSelectionAnchor): void {
    const anchor = this.context.selectionAnchor() ?? point
    if (!anchor) return
    this.#menu.show(anchor.x, anchor.y, anchor.bottom)
    this.#tick()
  }

  #items(): readonly TouchMenuItem[] {
    const context = this.context
    const state = context.inputCommandState()
    const clipboard = context.element.ownerDocument.defaultView?.navigator.clipboard
    const failureMessage = 'Clipboard access is required. Allow access and try again.'
    const items: TouchMenuItem[] = [
      {
        id: TouchInputCommand.cut,
        label: 'Cut',
        disabled: !state.editable || !clipboard?.writeText,
        failureMessage,
        run: () => context.runInputCommand(TouchInputCommand.cut),
      },
      {
        id: TouchInputCommand.copy,
        label: 'Copy',
        disabled: !clipboard?.writeText,
        failureMessage,
        run: () => context.runInputCommand(TouchInputCommand.copy),
      },
      {
        id: TouchInputCommand.paste,
        label: 'Paste',
        disabled: !state.editable || !clipboard?.readText,
        failureMessage,
        run: () => context.runInputCommand(TouchInputCommand.paste),
      },
      {
        id: TouchInputCommand.selectAll,
        label: 'Select all',
        run: () => {
          // Only clipboard commands return a promise; select-all applies synchronously.
          void context.runInputCommand(TouchInputCommand.selectAll)
          this.#show()
        },
      },
    ]
    if (state.editable && state.canUndo)
      items.push({
        id: TouchInputCommand.undo,
        label: 'Undo',
        run: () => context.runInputCommand(TouchInputCommand.undo),
      })
    if (state.editable && state.canRedo)
      items.push({
        id: TouchInputCommand.redo,
        label: 'Redo',
        run: () => context.runInputCommand(TouchInputCommand.redo),
      })
    return items.concat(
      this.options.items?.({ selectedText: context.selectedText(), editable: state.editable }) ??
        [],
    )
  }
}
