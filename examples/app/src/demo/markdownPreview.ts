import {
  scheduleFrame,
  type ScheduledFrame,
  type Editor,
  type EditorViewContributionContext,
} from '@singapore-editor/dom'
import type { EditorTheme } from '@singapore-editor/core'
import type { HighlightingService } from '@singapore-editor/highlighting'
import type { MarkdownPluginOptions } from '@singapore-editor/markdown'
import { previewCode } from '../lexicalPreview.ts'

export function previewOptions(
  service: HighlightingService,
  definition: EditorTheme,
): MarkdownPluginOptions {
  return {
    mode: 'preview',
    previewCode,
    openLink: (href) => {
      window.open(href, '_blank', 'noopener,noreferrer')
    },
    highlightCode: async (value, language, signal) => {
      const result = await service.highlight(value, {
        language,
        signal,
        theme: { format: 'editor', definition },
      })
      return result.tokens
    },
  }
}

export function connectMarkdownScroll(writer: Editor, preview: HTMLElement) {
  const link = writer.addPlugin({
    name: 'demo.markdown.scroll',
    activate: (context) =>
      context.registerViewContribution({
        createContribution: (view) => linkPanes(writer, view, preview),
      }),
  })
  return () => link.dispose()
}

type Side = 'source' | 'preview'

// Interpolate between the same two block starts in either direction. The ends
// of the scroll tracks are anchors too, even when the last block is very tall.
function correspondingTop(
  view: EditorViewContributionContext,
  preview: HTMLElement,
  leader: Side,
  sourceHeight: number,
) {
  const source = view.scrollElement
  const end = {
    // The native scroller also includes the blank space reserved by scrollPastEnd.
    source: sourceHeight - view.viewportOverlayElement.clientHeight,
    preview: preview.scrollHeight - preview.clientHeight,
  }
  const follower = leader === 'source' ? 'preview' : 'source'
  const top = leader === 'source' ? source.scrollTop : preview.scrollTop
  if (top <= 0 || end.source <= 0 || end.preview <= 0) return 0
  if (top >= end[leader] - 1) return end[follower]

  const blocks = preview.firstElementChild!.children
  const origin = preview.getBoundingClientRect().top - preview.scrollTop
  let before = { source: 0, preview: 0 }
  let after = end
  let low = 0
  let high = blocks.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const block = blocks[mid] as HTMLElement
    const offset = Number(block.dataset.start)
    const point = {
      source: Number.isFinite(offset) ? view.getRowTopForOffset(offset) : end.source,
      preview: block.getBoundingClientRect().top - origin,
    }
    if (point.source <= 0 || point.preview <= 0) {
      low = mid + 1
      continue
    }
    if (point.source >= end.source || point.preview >= end.preview) {
      high = mid
      continue
    }
    if (point[leader] <= top) {
      before = point
      low = mid + 1
      continue
    }
    after = point
    high = mid
  }
  const fraction = (top - before[leader]) / (after[leader] - before[leader])
  return before[follower] + fraction * (after[follower] - before[follower])
}

function linkPanes(writer: Editor, view: EditorViewContributionContext, preview: HTMLElement) {
  const source = view.scrollElement
  let sourceHeight = writer.getContentHeight()
  const heightListener = writer.onDidChangeContentHeight((height) => {
    sourceHeight = height
  })
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const last = { source: source.scrollTop, preview: preview.scrollTop }
  let frame: ScheduledFrame | undefined
  let leader: Side = 'source'
  let start = 0
  let target = 0
  let started = 0
  let lastFrame = 0

  function step(now: number) {
    frame = undefined
    const follower = leader === 'source' ? 'preview' : 'source'
    const port = follower === 'source' ? source : preview
    // Input can move the follower before its native scroll event is delivered.
    if (port.scrollTop !== last[follower]) return
    lastFrame = now
    const progress = motion.matches ? 1 : Math.min(1, Math.max(0, now - started) / 180)
    port.scrollTop = target + (start - target) * (1 - progress) ** 3
    last[follower] = port.scrollTop
    if (progress < 1 && port.scrollTop !== target) frame = scheduleFrame(step)
  }

  function follow(side: Side) {
    leader = side
    if (!preview.hasAttribute('data-ready')) {
      frame?.cancel()
      frame = undefined
      return
    }
    target = correspondingTop(view, preview, side, sourceHeight)
    start = side === 'source' ? preview.scrollTop : source.scrollTop
    // Retarget from the previous frame so continuous wheel input still advances.
    started = frame ? lastFrame : performance.now()
    if (motion.matches) {
      frame?.cancel()
      return step(started)
    }
    if (frame) return
    lastFrame = started
    frame = scheduleFrame(step)
  }

  function scrolled(side: Side, port: HTMLElement) {
    if (port.scrollTop === last[side]) return
    last[side] = port.scrollTop
    follow(side)
  }

  const fromSource = () => scrolled('source', source)
  const fromPreview = () => scrolled('preview', preview)
  source.addEventListener('scroll', fromSource)
  preview.addEventListener('scroll', fromPreview)
  const ready = new MutationObserver(() => follow(leader))
  ready.observe(preview, { attributeFilter: ['data-ready'] })
  follow(leader)
  return {
    inputs: [],
    update() {},
    dispose() {
      frame?.cancel()
      heightListener.dispose()
      ready.disconnect()
      source.removeEventListener('scroll', fromSource)
      preview.removeEventListener('scroll', fromPreview)
    },
  }
}
