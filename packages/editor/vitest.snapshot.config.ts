import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { arch, cpus, release, type } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import { browserTestResponses } from '../../scripts/browser-test-responses.ts'
import { runTempDir } from '../../scripts/run-temp-dir.ts'
import { workspaceRoot } from '../../scripts/workspace-root.ts'
import {
  buildDocumentPaintEntry,
  proveDocumentPaintFirstFrame,
  settleDocumentPaint,
} from './test/env/document-paint-first-frame.ts'

// Each run works in its own temporary directory. On exit the report is copied to a fresh
// directory under DOCUMENT_PAINT_OUT (default: bench-output/document-paint, gitignored), and only
// when the run produced results, so metadata never sits beside another run's rows.
const reportRoot =
  process.env.DOCUMENT_PAINT_OUT ?? join(import.meta.dirname, 'bench-output/document-paint')
const evidence = runTempDir('document-paint', (directory) => {
  if (!existsSync(join(directory, 'results.json'))) return
  const report = join(
    reportRoot,
    `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`,
  )
  mkdirSync(report, { recursive: true })
  cpSync(directory, report, { recursive: true })
  console.info('Document paint report', report)
})
const results: unknown[] = []
const require = createRequire(import.meta.url)
writeFileSync(
  join(evidence, 'environment.json'),
  JSON.stringify(
    {
      os: { type: type(), release: release(), arch: arch(), cpu: cpus()[0]?.model },
      runtime: process.versions,
      playwright: require('@playwright/test/package.json').version,
      vitest: require('vitest/package.json').version,
      method: {
        repetitions: 30,
        percentileIndex: 28,
        widths: [320, 390, 1280],
        dpr: [1, 2, 3],
        timers: 'decode, synchronous mount, forced layout; font already ready',
        pixels: 'exact RGBA, caret-only mask; live, replay and serialized HTML',
        qualification:
          'restore timing experiment; site startup and first-painted frame remain unqualified',
      },
    },
    null,
    2,
  ),
)
console.info('Document paint evidence', evidence)

export default defineConfig({
  plugins: [browserTestResponses()],
  server: { fs: { allow: [workspaceRoot] } },
  optimizeDeps: { exclude: ['web-tree-sitter', 'tree-sitter-md'] },
  test: {
    ...browserTestTimeouts,
    include: ['test/documentPaint.browser.test.ts'],
    testTimeout: 120_000,
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      viewport: { width: 1400, height: 900 },
      provider: playwright(),
      commands: {
        proofDocumentPaintFirstFrame: async (
          { page, project },
          payload: string,
          markup: string,
          width: number,
          javaScriptEnabled: boolean,
          activationMode:
            | 'success'
            | 'refused'
            | 'throws'
            | 'missing'
            | 'missing-deferred' = 'success',
        ) =>
          proveDocumentPaintFirstFrame(
            page,
            project.name,
            evidence,
            payload,
            markup,
            width,
            javaScriptEnabled,
            activationMode,
          ),
        proofDocumentPaintCold: async (
          { page, project },
          payload: string,
          fonts: readonly (readonly [string, string])[],
          width: number,
        ) => {
          // Measure a production-style import in the browser, with bundling outside the timer.
          const bundle = await buildDocumentPaintEntry()
          if (!bundle.success || !bundle.metafile || !bundle.outputs[0])
            throw new Error('Failed to bundle the document paint entry', { cause: bundle.logs })
          const bundleInputs = Object.keys(bundle.metafile.inputs)
          const script = await bundle.outputs[0].text()
          const dpr = await page.evaluate(() => devicePixelRatio)
          const context = await page
            .context()
            .browser()!
            .newContext({
              deviceScaleFactor: dpr,
              viewport: { width: 1400, height: 900 },
            })
          const requests: string[] = []
          const origin = new URL(page.url()).origin
          const url = `${origin}/document-paint-cold-proof`
          const entry = `${origin}/document-paint-cold-entry.js`
          try {
            await context.route(url, (route) =>
              route.fulfill({
                contentType: 'text/html',
                body: '<!doctype html><body style="margin:0"><div id="document-paint-proof"></div>',
              }),
            )
            await context.route(entry, (route) =>
              route.fulfill({ contentType: 'text/javascript', body: script }),
            )
            context.on('request', (request) => requests.push(new URL(request.url()).pathname))
            const cold = await context.newPage()
            await cold.goto(url)
            const result = await cold.evaluate(
              async ({ payload, entry, fonts, width }) => {
                const start = performance.now()
                for (const [family, source] of fonts) {
                  const face = new FontFace(family, `url(${source})`)
                  document.fonts.add(await face.load())
                }
                await document.fonts.ready
                const fontReady = performance.now()
                const { decodePaintSnapshot, mountPaintSnapshot } = await import(
                  /* @vite-ignore */ entry
                )
                const imported = performance.now()
                const paint = decodePaintSnapshot(payload)
                const decoded = performance.now()
                const host = document.querySelector<HTMLElement>('#document-paint-proof')!
                host.style.width = `${width}px`
                const mounted = mountPaintSnapshot(host, paint, { width })
                const inserted = performance.now()
                mounted.element.getBoundingClientRect()
                const laidOut = performance.now()
                await new Promise(requestAnimationFrame)
                await new Promise(requestAnimationFrame)
                return {
                  fontWaitMs: fontReady - start,
                  importMs: imported - fontReady,
                  decodeMs: decoded - imported,
                  mountMs: inserted - decoded,
                  layoutMs: laidOut - inserted,
                  frameOpportunityMs: performance.now() - laidOut,
                  rowCount: mounted.rowCount,
                  height: mounted.height,
                }
              },
              { payload, entry, fonts, width },
            )
            const image = await cold.locator('#document-paint-proof').screenshot()
            writeFileSync(join(evidence, `${project.name}-cold-entry.png`), image)
            return { ...result, requests, bundleInputs, image: image.toString('base64') }
          } finally {
            await context.close()
          }
        },
        proofDocumentPaintThrottle: async ({ page, project }, rate: number) => {
          if (!project.name.includes('chromium')) return false
          const session = await page.context().newCDPSession(page)
          await session.send('Emulation.setCPUThrottlingRate', { rate })
          return true
        },
        proofDocumentPaintScreenshot: async ({ iframe, project, page }, label: string) => {
          const target = iframe.locator('#document-paint-proof')
          const bounds = await target.boundingBox()
          if (bounds) {
            const height = Math.min(16000, Math.ceil(bounds.height + 100))
            await page.setViewportSize({ width: 1400, height })
            await page.locator('iframe').evaluateAll((frames, height) => {
              for (const frame of frames)
                frame.style.setProperty('height', `${height}px`, 'important')
            }, height)
          }
          await settleDocumentPaint(target)
          const image = await target.screenshot({ animations: 'allow' })
          writeFileSync(join(evidence, `${project.name}-${label}.png`), image)
          return image.toString('base64')
        },
        proofDocumentPaintResult: async (
          { project, page },
          result: Record<string, unknown>,
          payload: string,
        ) => {
          results.push({
            ...result,
            engine: project.name,
            userAgent: await page.evaluate(() => navigator.userAgent),
            bytes: Buffer.byteLength(payload),
            gzipBytes: gzipSync(payload).byteLength,
          })
          writeFileSync(join(evidence, 'results.json'), JSON.stringify(results, null, 2))
        },
      },
      instances: ['chromium', 'webkit'].flatMap((browser) =>
        [1, 2, 3].map((deviceScaleFactor) => ({
          browser: browser as 'chromium' | 'webkit',
          name: `snapshot-${browser}-dpr${deviceScaleFactor}`,
          provider: playwright({ contextOptions: { deviceScaleFactor } }),
        })),
      ),
    },
  },
})
