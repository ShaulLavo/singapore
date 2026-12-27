import { ArrowKey } from './domInput'
import type { TouchMenuItem } from '../types'
import type { TouchSelectionAnchor } from './touchSelection'
import { acquireTouchMenuStyles, releaseTouchMenuStyles } from './touchSelectionStyles'

const MENU_THEME_TOKENS = [
  '--editor-touch-menu-background',
  '--editor-touch-menu-foreground',
  '--editor-touch-menu-action-background',
  '--editor-z-overlay-popup',
]

export class TouchSelectionMenu {
  private element: HTMLDivElement | null = null
  private anchor: TouchSelectionAnchor | null = null
  private style: HTMLStyleElement | null = null
  private disposed = false

  constructor(
    private readonly editor: HTMLElement,
    private readonly items: () => readonly TouchMenuItem[],
    private readonly selectionAnchor: () => TouchSelectionAnchor | null,
    private readonly haptics = false,
  ) {}

  show(x: number, y: number, bottom = y + 16): void {
    if (this.disposed) return
    this.hide()
    const items = this.items()
    if (this.disposed) return

    const document = this.editor.ownerDocument
    const style = (this.style ??= acquireTouchMenuStyles(document))
    if (!style.isConnected) document.head.append(style)

    const element = document.createElement('div')
    element.className = 'editor-touch-menu'
    element.setAttribute('role', 'toolbar')
    element.setAttribute('aria-label', 'Selection actions')
    this.applyTheme(element)
    const actions = document.createElement('div')
    actions.className = 'editor-touch-menu-actions'
    element.append(actions)
    const nativeSwitch =
      this.haptics &&
      !document.defaultView?.navigator.vibrate &&
      'switch' in document.createElement('input')
    for (const item of items) actions.append(this.createButton(item, element, nativeSwitch))
    element.addEventListener('mousedown', (event) => event.preventDefault())
    element.addEventListener('keydown', this.keyDown)
    document.body.append(element)
    this.element = element
    // See browser-quirks.md#touch-menu-visual-viewport for keyboard and pinch geometry.
    const viewport = document.defaultView?.visualViewport
    this.anchor = { x, y, bottom }
    this.position()
    document.addEventListener('pointerdown', this.outside, { capture: true })
    viewport?.addEventListener('resize', this.position)
    viewport?.addEventListener('scroll', this.position)
  }

  private applyTheme(element: HTMLDivElement): void {
    const theme = this.editor.dataset.editorThemeType
    if (theme) element.dataset.editorThemeType = theme

    const style = this.editor.ownerDocument.defaultView?.getComputedStyle(this.editor)
    for (const name of MENU_THEME_TOKENS) {
      const value = style?.getPropertyValue(name)
      if (value) element.style.setProperty(name, value)
    }
  }

  private createButton(
    item: TouchMenuItem,
    element: HTMLDivElement,
    nativeSwitch: boolean,
  ): HTMLElement {
    const document = element.ownerDocument
    const control = nativeSwitch ? null : document.createElement('button')
    if (control) {
      control.type = 'button'
      control.disabled = item.disabled ?? false
    }
    const button: HTMLElement = control ?? document.createElement('label')
    button.setAttribute('role', 'button')
    button.tabIndex = item.disabled ? -1 : 0
    button.textContent = item.label
    button.dataset.action = item.id
    button.setAttribute('aria-disabled', String(item.disabled ?? false))

    const switchInput = nativeSwitch && !item.disabled ? document.createElement('input') : null
    if (switchInput) {
      // See browser-quirks.md#touch-haptic-availability for trusted label activation only.
      switchInput.type = 'checkbox'
      switchInput.setAttribute('switch', '')
      switchInput.setAttribute('aria-hidden', 'true')
      switchInput.style.visibility = 'hidden'
      switchInput.style.position = 'absolute'
      switchInput.style.pointerEvents = 'none'
      button.append(switchInput)
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        button.click()
      })
    }
    button.addEventListener('click', (event) => {
      if (item.disabled || (switchInput && event.target !== switchInput)) return
      this.run(item, element)
    })
    return button
  }

  hide = (): void => {
    if (!this.element) return
    const document = this.element.ownerDocument
    const viewport = document.defaultView?.visualViewport
    viewport?.removeEventListener('resize', this.position)
    viewport?.removeEventListener('scroll', this.position)
    document.removeEventListener('pointerdown', this.outside, { capture: true })
    this.element.remove()
    this.element = null
    this.anchor = null
  }

  dispose(): void {
    this.disposed = true
    this.hide()
    if (!this.style) return
    releaseTouchMenuStyles(this.style.ownerDocument)
    this.style = null
  }

  private position = (): void => {
    const element = this.element
    if (!element) return
    const anchor = this.selectionAnchor() ?? this.anchor
    if (!anchor) return
    const { x, y, bottom } = anchor
    const document = this.editor.ownerDocument
    const viewport = document.defaultView?.visualViewport
    const width = viewport?.width ?? document.documentElement.clientWidth
    const left = viewport?.offsetLeft ?? 0
    const top = viewport?.offsetTop ?? 0
    const height = viewport?.height ?? document.documentElement.clientHeight
    element.style.maxWidth = `${Math.max(0, width - 16)}px`
    const bounds = element.getBoundingClientRect()
    element.style.left = `${Math.max(left + 8, Math.min(left + width - bounds.width - 8, x - bounds.width / 2))}px`
    const above = y - bounds.height - 16 >= top + 8
    element.dataset.side = above ? 'top' : 'bottom'
    element.style.top = `${Math.max(top + 8, Math.min(top + height - bounds.height - 8, above ? y - bounds.height - 16 : bottom + 16))}px`
    element.style.setProperty(
      '--editor-touch-arrow-x',
      `${Math.max(16, Math.min(bounds.width - 16, x - Number.parseFloat(element.style.left)))}px`,
    )
  }

  private outside = (event: PointerEvent): void => {
    const node = this.editor.ownerDocument.defaultView?.Node
    if (node && event.target instanceof node && this.element?.contains(event.target)) return
    this.hide()
  }

  private keyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      this.hide()
      return
    }
    if (event.key !== ArrowKey.left && event.key !== ArrowKey.right) return
    const buttons = Array.from(
      this.element?.querySelectorAll<HTMLElement>('[data-action][aria-disabled="false"]') ?? [],
    )
    const current = buttons.findIndex(
      (button) => button === this.editor.ownerDocument.activeElement,
    )
    const direction = event.key === ArrowKey.left ? -1 : 1
    buttons[(current + direction + buttons.length) % buttons.length]?.focus()
    event.preventDefault()
  }

  private run(item: TouchMenuItem, element: HTMLDivElement): void {
    if (this.element !== element || element.hasAttribute('aria-busy')) return
    element.setAttribute('aria-busy', 'true')
    // See browser-quirks.md#touch-clipboard-user-activation for synchronous activation.
    let result: void | Promise<void>
    try {
      result = item.run()
    } catch {
      this.failed(element, item.failureMessage)
      return
    }
    void Promise.resolve(result).then(
      () => {
        element.removeAttribute('aria-busy')
        if (this.element === element) this.hide()
      },
      () => this.failed(element, item.failureMessage),
    )
  }

  private failed(element: HTMLDivElement, message?: string): void {
    element.removeAttribute('aria-busy')
    if (this.element !== element) return
    let status = element.querySelector('[role="status"]')
    if (!status) {
      status = this.editor.ownerDocument.createElement('span')
      status.setAttribute('role', 'status')
      element.append(status)
    }
    status.textContent = message ?? 'The action could not finish. Try again.'
  }
}
