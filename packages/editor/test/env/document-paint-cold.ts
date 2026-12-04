import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { buildDocumentPaintEntry } from './document-paint-first-frame.ts'

export type DocumentPaintColdInput = {
  readonly payload: string
  readonly fonts: readonly (readonly [string, string])[]
  readonly width: number
  readonly sourceEntry?: string
}

async function measureColdPaint({
  payload,
  entry,
  fonts,
  width,
}: DocumentPaintColdInput & { readonly entry: string }) {
  const start = performance.now()
  for (const [family, source] of fonts) {
    const face = new FontFace(family, `url(${source})`)
    document.fonts.add(await face.load())
  }
  await document.fonts.ready
  const fontReady = performance.now()
  const { decodePaintSnapshot, mountPaintSnapshot }: typeof import('../../src/paint') =
    await import(/* @vite-ignore */ entry)
  const imported = performance.now()
  const paint = decodePaintSnapshot(payload)
  const decoded = performance.now()
  const host = document.querySelector<HTMLElement>('#document-paint-proof')
  if (!paint || !host) throw new Error('Invalid cold paint fixture')
  host.style.width = `${width}px`
  const mounted = mountPaintSnapshot(host, paint, { width })
  const inserted = performance.now()
  if (!mounted) throw new Error('Cold paint did not mount')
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
}

async function buildColdBundle() {
  const bundle = await buildDocumentPaintEntry()
  const output = bundle.outputs[0]
  if (!bundle.success || !bundle.metafile || !output)
    throw new Error('Failed to bundle the document paint entry', { cause: bundle.logs })
  return { script: await output.text(), inputs: Object.keys(bundle.metafile.inputs) }
}

export async function proveDocumentPaintCold(
  page: Page,
  project: string,
  evidence: string,
  input: DocumentPaintColdInput,
) {
  const { sourceEntry } = input
  const bundle = sourceEntry === undefined ? await buildColdBundle() : null
  const browser = page.context().browser()
  if (!browser) throw new Error('A browser is required for the cold paint proof')
  const context = await browser.newContext({
    deviceScaleFactor: await page.evaluate(() => devicePixelRatio),
    viewport: { width: 1400, height: 900 },
  })
  const requests: string[] = []
  const origin = new URL(page.url()).origin
  const url = `${origin}/document-paint-cold-proof`
  const entry = sourceEntry ?? `${origin}/document-paint-cold-entry.js`
  try {
    await context.route(url, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="document-paint-proof"></div>',
      }),
    )
    if (bundle) {
      await context.route(entry, (route) =>
        route.fulfill({ contentType: 'text/javascript', body: bundle.script }),
      )
    }
    context.on('request', (request) => requests.push(new URL(request.url()).pathname))
    const cold = await context.newPage()
    await cold.goto(url)
    const timings = await cold.evaluate(measureColdPaint, { ...input, entry })
    const image = await cold.locator('#document-paint-proof').screenshot()
    const label = sourceEntry === undefined ? 'bundle' : 'source'
    writeFileSync(join(evidence, `${project}-cold-${label}.png`), image)
    return {
      ...timings,
      requests,
      bundleInputs: bundle?.inputs ?? [],
      image: image.toString('base64'),
    }
  } finally {
    await context.close()
  }
}
