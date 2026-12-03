import { resolveMinimapOptions } from '../src/options'
import { MinimapWorkerRenderer } from '../src/renderer'
import type { MinimapBaseStyles } from '../src/types'

/** Fixed theme colors, so renderer output does not depend on a host stylesheet. */
export function rendererBaseStyles(): MinimapBaseStyles {
  return {
    background: { r: 0, g: 0, b: 0, a: 255 },
    foreground: { r: 255, g: 255, b: 255, a: 255 },
    foregroundOpacity: 1,
    selection: { r: 10, g: 20, b: 30, a: 255 },
    minimapBackground: { r: 0, g: 0, b: 0, a: 255 },
    slider: 'rgba(255, 255, 255, 0.2)',
    sliderHover: 'rgba(255, 255, 255, 0.3)',
    sliderActive: 'rgba(255, 255, 255, 0.4)',
    fontFamily: 'monospace',
  }
}

/** A renderer initialized with default options on canvases whose 2D context is an empty stub. */
export function createStubCanvasRenderer(): MinimapWorkerRenderer {
  const renderer = new MinimapWorkerRenderer()
  const canvas = { getContext: () => ({}) } as unknown as OffscreenCanvas
  renderer.init({
    mainCanvas: canvas,
    decorationsCanvas: canvas,
    options: resolveMinimapOptions(),
    styles: rendererBaseStyles(),
  })
  return renderer
}
