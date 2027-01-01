type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

export function intersects(text: Box, viewport: Box) {
  return (
    Math.min(text.right, viewport.right) > Math.max(text.left, viewport.left) &&
    Math.min(text.bottom, viewport.bottom) > Math.max(text.top, viewport.top)
  )
}

function visibleToken(range: Range, viewport: Box, color: string, base: string) {
  if (!color || color === base || !range.toString().trim()) return
  const box = range.getBoundingClientRect()
  if (!intersects(box, viewport)) return
  return { text: range.toString().slice(0, 32), color, base, x: box.x, y: box.y }
}

function highlightedRange(source: AbstractRange, name: string, viewport: HTMLElement) {
  const parent = source.startContainer.parentElement
  if (!parent || !viewport.contains(parent) || !parent.closest('.editor-virtualized-row')) return
  // The CSS registry also accepts StaticRange, which lacks geometry methods.
  const range = document.createRange()
  range.setStart(source.startContainer, source.startOffset)
  range.setEnd(source.endContainer, source.endOffset)
  const color = getComputedStyle(parent, `::highlight(${name})`).color
  return visibleToken(
    range,
    viewport.getBoundingClientRect(),
    color,
    getComputedStyle(parent).color,
  )
}

export function singaporeColor(viewport: HTMLElement) {
  for (const [name, ranges] of CSS.highlights) {
    if (!name.startsWith('editor-shared-token-')) continue
    for (const source of ranges) {
      const token = highlightedRange(source, name, viewport)
      if (token) return token
    }
  }
}

export function codeMirrorColor(viewport: HTMLElement) {
  for (const span of viewport.querySelectorAll('.cm-line span[class]')) {
    const range = document.createRange()
    range.selectNodeContents(span)
    const line = span.closest('.cm-line')!
    const token = visibleToken(
      range,
      viewport.getBoundingClientRect(),
      getComputedStyle(span).color,
      getComputedStyle(line).color,
    )
    if (token) return token
  }
}
