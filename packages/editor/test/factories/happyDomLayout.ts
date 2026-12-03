/**
 * happy-dom lays nothing out: every element has a zero-sized box, no observer ever reports a size,
 * and there is no caret hit test. These stand in for the layout a test needs, one piece at a time.
 */

type ObservedSize = {
  readonly height?: number
  readonly width?: number
}

/** Collects every observer the editor creates so a test can report a size to the one it wants. */
export class MockResizeObserver implements ResizeObserver {
  static instances: MockResizeObserver[] = []

  /** The observer watching `element`; throws when the editor never observed it. */
  static observing(element: Element): MockResizeObserver {
    const observer = MockResizeObserver.instances.find((candidate) =>
      candidate.observed.has(element),
    )
    if (!observer) throw new Error('No MockResizeObserver is observing the element')
    return observer
  }

  readonly callback: ResizeObserverCallback
  readonly observed = new Set<Element>()

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    MockResizeObserver.instances.push(this)
  }

  observe(target: Element): void {
    this.observed.add(target)
  }

  unobserve(target: Element): void {
    this.observed.delete(target)
  }

  disconnect(): void {
    this.observed.clear()
  }

  emit(target: Element, size: ObservedSize): void {
    this.callback([resizeObserverEntry(target, size.width ?? 0, size.height ?? 0)], this)
  }
}

function resizeObserverEntry(target: Element, width: number, height: number): ResizeObserverEntry {
  const box = { blockSize: height, inlineSize: width }
  return {
    target,
    contentRect: {
      bottom: height,
      height,
      left: 0,
      right: width,
      top: 0,
      width,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    },
    contentBoxSize: [box],
    borderBoxSize: [box],
    devicePixelContentBoxSize: [box],
  }
}

/** Gives the scroll element the box the virtualizer and hit test measure rows against. */
export function mockEditorViewport(
  element: HTMLElement,
  width: number,
  height: number,
  scrollHeight = 200,
): void {
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: height })
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: scrollHeight })
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      bottom: height,
      height,
      left: 0,
      right: width,
      top: 0,
      width,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  })
}

type CaretDocument = Document & {
  caretRangeFromPoint?: (x: number, y: number) => Range | null
}

/**
 * Answers `document.caretRangeFromPoint` with a collapsed range in `textNode`. `offset` is either
 * the one offset every point resolves to, or the offset for a point's x (null for a miss).
 * Returns the restore function.
 */
export function installCaretRangeFromPoint(
  textNode: Text,
  offset: number | ((x: number) => number | null),
): () => void {
  const original = (document as CaretDocument).caretRangeFromPoint
  const offsetAt = typeof offset === 'number' ? () => offset : offset
  Object.defineProperty(document, 'caretRangeFromPoint', {
    configurable: true,
    value: (x: number) => {
      const resolved = offsetAt(x)
      if (resolved === null) return null
      const range = document.createRange()
      range.setStart(textNode, resolved)
      range.setEnd(textNode, resolved)
      return range
    },
  })

  return () => {
    if (!original) {
      Reflect.deleteProperty(document, 'caretRangeFromPoint')
      return
    }
    Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: original })
  }
}
