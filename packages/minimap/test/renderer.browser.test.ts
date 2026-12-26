import { describe, expect, it } from 'vitest'
import { runRasterPixelOracle } from './raster-pixel-oracle'
import { MinimapWorkerRenderer } from '../src/renderer'
import { resolveMinimapOptions } from '../src/options'
import { rendererBaseStyles } from './rendererFixture'

describe.skipIf(
  typeof OffscreenCanvas === 'undefined' || !new OffscreenCanvas(1, 1).getContext('2d'),
)('minimap raster reuse', () => {
  it('previews only tokenless off-screen rows and replaces the preview with exact pixels', () => {
    const renderer = new MinimapWorkerRenderer()
    const mainCanvas = new OffscreenCanvas(1, 1)
    renderer.init({
      mainCanvas,
      decorationsCanvas: new OffscreenCanvas(1, 1),
      options: resolveMinimapOptions({ renderCharacters: false }),
      styles: rendererBaseStyles(),
    })
    const lines = Array.from({ length: 100 }, (_, i) => ({ text: `foo ${100 + i}`, length: 7 }))
    const green = { r: 0, g: 255, b: 0, a: 255 }
    const red = { r: 255, g: 0, b: 0, a: 255 }
    const first = { start: 0, end: 7, color: green }
    const exact = { start: 24, end: 31, color: red }
    const pixels = (preview: boolean) => {
      renderer.render(preview)
      return mainCanvas.getContext('2d')!.getImageData(0, 0, mainCanvas.width, mainCanvas.height)
        .data
    }
    try {
      renderer.applySourceSummary({
        lines,
        lineStarts: lines.map((_, i) => i * 8),
        textLength: 799,
      })
      renderer.updateLayout(
        { devicePixelRatio: 1, rowHeight: 20, characterWidth: 8 },
        {
          clientWidth: 640,
          clientHeight: 40,
          minimapHeight: 40,
          scrollTop: 0,
          scrollLeft: 0,
          scrollWidth: 640,
          scrollHeight: 2000,
          scrollRow: 0,
          reservedWidth: 0,
          visibleStart: 0,
          visibleEnd: 2,
        },
      )
      renderer.setTokens([first, exact])
      const plain = pixels(false)
      const preview = pixels(true)
      expect(preview).not.toEqual(plain)
      expect(pixels(false)).toEqual(plain)
      // The second row is on screen and remains plain. The fourth has its own red tokens.
      const expected = lines.flatMap((_, i) => {
        if (i === 1) return []
        if (i === 3) return [exact]
        return [{ start: i * 8, end: i * 8 + 7, color: green }]
      })
      renderer.setTokens(expected)
      expect(pixels(false)).toEqual(preview)
      renderer.setTokens([{ ...first, color: red }, exact])
      expect(pixels(true)).not.toEqual(preview)
      // Conflicting colors on screen give no reliable hint for the rows beyond it.
      renderer.setTokens([first, { start: 8, end: 15, color: red }])
      expect(pixels(true)).toEqual(pixels(false))
      renderer.setTokens([])
      expect(pixels(true)).toEqual(pixels(false))
    } finally {
      renderer.dispose()
    }
  })

  it('matches complete repaints through scrolling and invalidation', () => {
    const result = runRasterPixelOracle()
    expect(result.cases).toBe(24)
    expect(result.frames).toBe(594)
    expect(result.comparedBytes).toBeGreaterThan(0)
  })
})
