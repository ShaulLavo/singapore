import { afterEach, expect, it, vi } from 'vitest'
import { commands } from 'vitest/browser'
import { ResizablePaneGroup } from '../src'

declare module 'vitest/browser' {
  interface BrowserCommands {
    startPaneDrag(): Promise<void>
    nudgePanePointer(): Promise<void>
    stopPaneDrag(): Promise<void>
  }
}

const cleanups: (() => void)[] = []
afterEach(async () => {
  try {
    await commands.stopPaneDrag()
  } finally {
    for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
  }
})

it.each(['pointercancel', 'lostpointercapture'])('finishes a drag on %s', async (event) => {
  const { host, handle, mount, committed } = fixture()
  const group = mount()
  let pointerId = 0
  handle.addEventListener('pointerdown', (down) => (pointerId = down.pointerId), { once: true })

  await commands.startPaneDrag()
  expect(handle.hasPointerCapture(pointerId)).toBe(true)
  expect(group.getLayout().left).toBe(60)
  expect(committed).not.toHaveBeenCalled()
  handle.dispatchEvent(new PointerEvent(event, { bubbles: true, pointerId: pointerId + 1 }))
  expect(handle.dataset.editorPaneHandleState).toBe('dragging')

  if (event === 'lostpointercapture') {
    handle.releasePointerCapture(pointerId)
    await commands.nudgePanePointer()
  } else {
    handle.dispatchEvent(new PointerEvent(event, { bubbles: true, pointerId }))
  }
  await expect.poll(() => handle.dataset.editorPaneHandleState).toBe('focus')
  expect(handle.hasPointerCapture(pointerId)).toBe(false)
  expect(committed).toHaveBeenCalledExactlyOnceWith({ left: 60, right: 40 })

  host.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId, clientX: 500 }))
  await commands.stopPaneDrag()
  expect(group.getLayout().left).toBe(60)
  expect(committed).toHaveBeenCalledTimes(1)

  await commands.startPaneDrag()
  await commands.stopPaneDrag()
  expect(committed).toHaveBeenLastCalledWith({ left: 70, right: 30 })
})

it('restores the borrowed host, panes, and handle before remounting them', async () => {
  const { original, root, handle, mount, committed } = fixture()
  const group = mount()
  await commands.startPaneDrag()
  group.dispose()
  await commands.stopPaneDrag()

  expect(root.innerHTML).toBe(original)
  expect(committed).not.toHaveBeenCalled()

  const remounted = mount()
  expect(handle.getAttribute('aria-valuenow')).toBe('50')
  await commands.startPaneDrag()
  await commands.stopPaneDrag()
  expect(remounted.getLayout()).toEqual({ left: 60, right: 40 })
  remounted.dispose()
  expect(root.innerHTML).toBe(original)
})

it('restores variable-backed inline styles on the borrowed elements', () => {
  const { host, handle, root, mount } = fixture()
  const pane = root.querySelector<HTMLElement>('#right')!
  host.style.setProperty('--original-overflow', 'auto')
  host.style.setProperty('--original-flow', 'row wrap')
  host.style.overflow = 'var(--original-overflow)'
  host.style.flexFlow = 'var(--original-flow)'
  for (const element of [pane, handle]) {
    element.style.setProperty('--original-flex', '2 3 20px')
    element.style.flex = 'var(--original-flex)'
  }

  const group = mount()
  pane.style.color = 'purple'
  group.dispose()

  expect(host.style.overflow).toBe('var(--original-overflow)')
  expect(host.style.flexFlow).toBe('var(--original-flow)')
  expect(getComputedStyle(host).overflow).toBe('auto')
  for (const element of [pane, handle]) {
    expect(element.style.flex).toBe('var(--original-flex)')
    expect(getComputedStyle(element).flex).toBe('2 3 20px')
  }
  expect(pane.style.color).toBe('purple')
})

it('restores the literal inline declarations with their original cascade', () => {
  const { root, mount } = fixture()
  const pane = root.querySelector<HTMLElement>('#right')!
  const style =
    '--original: 2 3 20px; flex: var(--original); flex-basis: 40px; min-width: 30px; min-inline-size: 40px;'
  pane.setAttribute('style', style)
  const group = mount()
  group.dispose()

  expect(pane.getAttribute('style')).toBe(style)
  expect(getComputedStyle(pane).flex).toBe('2 3 40px')
  expect(getComputedStyle(pane).minWidth).toBe('40px')
})

it('restores the original layout and preserves author edits made while mounted', () => {
  const { root, mount } = fixture()
  const pane = root.querySelector<HTMLElement>('#right')!
  pane.setAttribute(
    'style',
    '--pad: 13px; --f: 2 3 20px; flex: var(--f); flex-basis: 40px; color: red; padding: 7px;',
  )
  const group = mount()
  expect(getComputedStyle(pane).flexGrow).toBe('50')
  group.setLayout({ left: 40, right: 60 })
  expect(getComputedStyle(pane).flexGrow).toBe('60')
  pane.style.padding = 'var(--pad)'
  pane.style.setProperty('color', 'green', 'important')
  group.dispose()

  const style = getComputedStyle(pane)
  expect(style.flex).toBe('2 3 40px')
  expect(style.padding).toBe('13px')
  expect(pane.style.getPropertyPriority('color')).toBe('important')
})

it('keeps the applied split when a host is reattached and restores inline priorities', () => {
  const { root, host, mount } = fixture()
  const pane = root.querySelector<HTMLElement>('#right')!
  host.style.setProperty('display', 'grid', 'important')
  pane.style.setProperty('flex-grow', '2', 'important')
  const group = mount()
  expect(getComputedStyle(host).display).toBe('flex')
  group.setLayout({ left: 30, right: 70 })
  host.remove()
  root.append(host)
  expect(getComputedStyle(pane).flexGrow).toBe('70')

  group.dispose()
  expect(host.style.getPropertyPriority('display')).toBe('important')
  expect(pane.style.getPropertyPriority('flex-grow')).toBe('important')
  expect(getComputedStyle(host).display).toBe('grid')
  expect(getComputedStyle(pane).flexGrow).toBe('2')
})

it('preserves the other sides of a shorthand when one longhand changes during a mount', () => {
  const { root, mount } = fixture()
  const pane = root.querySelector<HTMLElement>('#right')!
  pane.setAttribute('style', '--m: 1px 2px 3px 4px; margin: var(--m); margin-left: 8px;')
  const group = mount()
  pane.style.marginLeft = '9px'
  expect(getComputedStyle(pane).margin).toBe('1px 2px 3px 9px')
  group.dispose()
  expect(getComputedStyle(pane).margin).toBe('1px 2px 3px 9px')
})

it('restores inline CSSOM styles under a policy that blocks style attributes', async () => {
  const frame = await emptyFrame()
  const doc = frame.contentDocument!
  blockStyleAttributes(doc)
  const host = doc.body.appendChild(doc.createElement('div'))
  const left = host.appendChild(doc.createElement('section'))
  const right = host.appendChild(doc.createElement('section'))
  const blockedStyle = 'flex-grow: 3; margin-left: 31px;'
  host.style.setProperty('display', 'grid', 'important')
  left.style.setProperty('flex-grow', '2', 'important')
  right.setAttribute('style', blockedStyle)
  const frameWindow = frame.contentWindow!
  expect(frameWindow.getComputedStyle(right).marginLeft).toBe('0px')
  expect(frameWindow.getComputedStyle(right).flexGrow).toBe('0')
  const group = new ResizablePaneGroup(host, {
    panes: [
      { id: 'left', element: left },
      { id: 'right', element: right },
    ],
  })
  cleanups.push(() => group.dispose())
  expect(frameWindow.getComputedStyle(host).display).toBe('flex')
  group.setLayout({ left: 30, right: 70 })
  expect(frameWindow.getComputedStyle(right).flexGrow).toBe('70')
  group.dispose()
  expect(frameWindow.getComputedStyle(host).display).toBe('grid')
  expect(frameWindow.getComputedStyle(left).flexGrow).toBe('2')
  expect(frameWindow.getComputedStyle(right).marginLeft).toBe('0px')
  expect(frameWindow.getComputedStyle(right).flexGrow).toBe('0')
  expect(right.getAttribute('style')).toBe(blockedStyle)
  expect(host.style.getPropertyPriority('display')).toBe('important')
  expect(left.style.getPropertyPriority('flex-grow')).toBe('important')
})

it.each([
  { shorthand: 'var(--f)', basis: '40px' },
  { shorthand: 'var(--f) !important', basis: '20px' },
])(
  'restores active flex $shorthand with a longhand override after a CSP change',
  async ({ shorthand, basis }) => {
    const frame = await emptyFrame()
    const doc = frame.contentDocument!
    const host = doc.body.appendChild(doc.createElement('div'))
    const left = host.appendChild(doc.createElement('section'))
    const right = host.appendChild(doc.createElement('section'))
    right.setAttribute('style', `--f: 2 3 20px; flex: ${shorthand}; flex-basis: 40px;`)
    blockStyleAttributes(doc)
    const frameWindow = frame.contentWindow!
    expect(frameWindow.getComputedStyle(right).flex).toBe(`2 3 ${basis}`)
    const group = new ResizablePaneGroup(host, {
      panes: [
        { id: 'left', element: left },
        { id: 'right', element: right },
      ],
    })
    cleanups.push(() => group.dispose())
    expect(frameWindow.getComputedStyle(right).flexGrow).toBe('50')
    group.dispose()
    expect(frameWindow.getComputedStyle(right).flex).toBe(`2 3 ${basis}`)
  },
)

it('restores empty custom properties after a CSP change', async () => {
  const frame = await emptyFrame()
  const doc = frame.contentDocument!
  const host = doc.body.appendChild(doc.createElement('div'))
  const left = host.appendChild(doc.createElement('section'))
  const right = host.appendChild(doc.createElement('section'))
  right.setAttribute('style', '--empty:; padding-left: var(--empty, 29px);')
  blockStyleAttributes(doc)
  const frameWindow = frame.contentWindow!
  expect(frameWindow.getComputedStyle(right).paddingLeft).toBe('0px')
  const group = new ResizablePaneGroup(host, {
    panes: [
      { id: 'left', element: left },
      { id: 'right', element: right },
    ],
  })
  cleanups.push(() => group.dispose())
  group.dispose()
  expect(frameWindow.getComputedStyle(right).paddingLeft).toBe('0px')
})

it('preserves caller updates to a custom property with an escaped colon', () => {
  const { right, mount } = fixture()
  right.style.setProperty('--a:b', 'old')
  const group = mount()
  right.style.setProperty('--a:b', 'new')
  group.dispose()
  expect(right.style.getPropertyValue('--a:b')).toBe('new')
})

async function emptyFrame(): Promise<HTMLIFrameElement> {
  const frame = document.createElement('iframe')
  cleanups.push(() => frame.remove())
  await new Promise<void>((resolve) => {
    frame.addEventListener('load', () => resolve(), { once: true })
    frame.srcdoc = '<!doctype html>'
    document.body.append(frame)
  })
  return frame
}

function blockStyleAttributes(doc: Document): void {
  const policy = doc.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "style-src 'none'"
  doc.head.append(policy)
}

function fixture() {
  const root = document.createElement('div')
  root.innerHTML = `<div class="host" style="width: 600px; height: 100px; display: grid;"><i></i><section id="right" style="flex-grow: 2;">R</section></div><section style="min-width: 4px;">L</section><button tabindex="7" role="button" style="width: 20px;">split</button><span></span>`
  const original = root.innerHTML
  const host = root.querySelector<HTMLElement>('.host')!
  const left = root.querySelector<HTMLElement>('section:not([id])')!
  const right = root.querySelector<HTMLElement>('#right')!
  const handle = root.querySelector('button')!
  document.body.append(root)
  cleanups.push(() => root.remove())
  const committed = vi.fn()
  const mount = () => {
    const group = new ResizablePaneGroup(host, {
      panes: [
        { id: 'left', element: left },
        { id: 'right', element: right },
      ],
      createHandle: () => handle,
      onLayoutChanged: committed,
    })
    cleanups.push(() => group.dispose())
    return group
  }
  return { committed, handle, host, mount, original, right, root }
}
