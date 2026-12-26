import { RevealBlock } from '../revealBlock'
import { CssKeyword } from '../../runtime/cssKeywords'

/** `scrollIntoView` block positions. */
const ScrollBlock = { start: 'start', center: 'center', end: 'end', nearest: 'nearest' } as const

export function revealContentRow(row: HTMLElement, requested: RevealBlock): void {
  const reading = contentReadingBounds(row)
  let block: ScrollLogicalPosition = ScrollBlock.nearest
  if (requested !== RevealBlock.centerIfOutside) block = requested
  if (requested === RevealBlock.centerIfOutside && !contentRowIsVisible(row, reading))
    block = ScrollBlock.center
  row.scrollIntoView({
    block,
    inline: 'nearest',
    behavior: reading.hasNonScrollingClip ? 'instant' : 'auto',
  })
  if (reading.hasNonScrollingClip && (block === ScrollBlock.center || !contentRowIsVisible(row)))
    alignToClippedViewport(row, block)
}

function contentRowIsVisible(row: HTMLElement, reading = contentReadingBounds(row)): boolean {
  const bounds = row.getBoundingClientRect()
  return bounds.top >= reading.top && bounds.bottom <= reading.bottom
}

function alignToClippedViewport(row: HTMLElement, block: ScrollLogicalPosition): void {
  const document = row.ownerDocument
  const window = document.defaultView!
  let delta = rowAlignmentCorrection(row, block)
  if (Math.abs(delta) < 1) return

  for (let ancestor = row.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor === document.scrollingElement) continue
    const overflow = window.getComputedStyle(ancestor).overflowY
    if (
      overflow !== CssKeyword.auto &&
      overflow !== CssKeyword.scroll &&
      overflow !== CssKeyword.hidden
    )
      continue
    if (ancestor.scrollHeight <= ancestor.clientHeight) continue
    const scale = ancestor.getBoundingClientRect().height / ancestor.offsetHeight || 1
    ancestor.scrollBy({ top: delta / scale, behavior: 'instant' })
    delta = rowAlignmentCorrection(row, block)
    if (Math.abs(delta) < 1) return
  }
  window.scrollBy({ top: delta, behavior: 'instant' })
}

function rowAlignmentCorrection(row: HTMLElement, block: ScrollLogicalPosition): number {
  const bounds = row.getBoundingClientRect()
  const reading = contentReadingBounds(row)
  if (!reading.hasNonScrollingClip || reading.bottom <= reading.top) return 0
  const first = bounds.top - reading.top
  const last = bounds.bottom - reading.bottom
  if (block === ScrollBlock.center) return (first + last) / 2
  if (block === ScrollBlock.end) return last
  if (block === ScrollBlock.start) return first
  if ((first >= 0 && last <= 0) || (first <= 0 && last >= 0)) return 0
  const taller = bounds.height > reading.bottom - reading.top
  return first < 0 === taller ? last : first
}

export function contentReadingBounds(element: HTMLElement): {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
  readonly hasNonScrollingClip: boolean
} {
  const window = element.ownerDocument.defaultView!
  const viewport = window.visualViewport
  let left = viewport?.offsetLeft ?? 0
  let right = left + (viewport?.width ?? window.innerWidth)
  let top = viewport?.offsetTop ?? 0
  let bottom = top + (viewport?.height ?? window.innerHeight)
  let clipTop = top
  let clipBottom = bottom
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor === element.ownerDocument.scrollingElement) continue
    const style = window.getComputedStyle(ancestor)
    const clipsX = clipsOverflow(style.overflowX)
    const clipsY = clipsOverflow(style.overflowY)
    if (!clipsX && !clipsY) continue
    const box = ancestor.getBoundingClientRect()
    if (clipsX) {
      const scale = ancestor.offsetWidth > 0 ? box.width / ancestor.offsetWidth : 1
      left = Math.max(left, box.left + ancestor.clientLeft * scale)
      right = Math.min(right, box.left + (ancestor.clientLeft + ancestor.clientWidth) * scale)
    }
    if (!clipsY) continue
    const scale = ancestor.offsetHeight > 0 ? box.height / ancestor.offsetHeight : 1
    const innerTop = box.top + ancestor.clientTop * scale
    const innerBottom = box.top + (ancestor.clientTop + ancestor.clientHeight) * scale
    if (style.overflowY === CssKeyword.clip) {
      clipTop = Math.max(clipTop, innerTop)
      clipBottom = Math.min(clipBottom, innerBottom)
      continue
    }
    top = Math.max(top, innerTop)
    bottom = Math.min(bottom, innerBottom)
  }
  return {
    left,
    right,
    top: Math.max(top, clipTop),
    bottom: Math.min(bottom, clipBottom),
    hasNonScrollingClip: clipTop > top || clipBottom < bottom,
  }
}

export function clipsOverflow(overflow: string): boolean {
  return (
    overflow === CssKeyword.auto ||
    overflow === CssKeyword.scroll ||
    overflow === CssKeyword.hidden ||
    overflow === CssKeyword.clip
  )
}
