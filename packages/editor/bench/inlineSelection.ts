import { chromium } from '@playwright/test'
import { resolve } from 'node:path'
import { createServer } from 'vite'

const entry = resolve(import.meta.dir, process.env.SINGAPORE_DOM_ENTRY ?? '../dist/index.js')
const server = await createServer({
  configFile: false,
  root: resolve(import.meta.dir, '..'),
  server: { port: 0, host: '127.0.0.1', fs: { allow: [resolve(import.meta.dir, '../../..')] } },
  plugins: [
    {
      name: 'inline-selection-fixture',
      configureServer({ middlewares }) {
        middlewares.use('/inline-selection', (_request, response) => {
          response.setHeader('Content-Type', 'text/html')
          response.end(
            '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/dist/style.css"><style>.bench-box{font:italic 0.9em serif;padding:0 0.3em}</style><div id="host" style="display:flex;width:700px;height:480px"></div>',
          )
        })
      },
    },
  ],
})

try {
  await server.listen()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(new URL('/inline-selection', server.resolvedUrls!.local[0]).href)
    await page.evaluate(() => document.fonts.ready)
    const runs = await page.evaluate(
      async ({ entry, coreEntry, passthrough, horizontal }) => {
        const { Editor, createInlineMap } = (await import(entry)) as typeof import('../src/index')
        const core = (await import(coreEntry)) as typeof import('@singapore-editor/core')
        const host = document.querySelector<HTMLElement>('#host')!
        const rich = 'plain line\n**bold** wrap [first\nsecond] then [third\nfourth] tail\n'
        const linkMarker = rich.indexOf('[first')
        const competing = rich.indexOf('second')
        const third = rich.indexOf('[third')
        const fourth = rich.indexOf('fourth')
        const bold = rich.indexOf('**bold**') + 2
        const candidatesFor = (block: number) => {
          const start = block * rich.length
          const span = (
            id: string,
            from: number,
            to: number,
            extra: Partial<import('../src/index').InlineReplacementSpec> = {},
          ) => ({
            id: `${block}:${id}`,
            startIndex: start + from,
            endIndex: start + to,
            text: '',
            ...extra,
          })
          return [
            span('open', bold - 2, bold, { groupId: `${block}:bold` }),
            span('close', bold + 4, bold + 6, { groupId: `${block}:bold` }),
            span('style', bold, bold + 4, {
              className: 'bench-box',
              wrap: 'text',
              reveal: 'never',
              passthrough,
              text: passthrough ? '' : 'bold',
            }),
            span('reveal', linkMarker, linkMarker + 2, { priority: 10 }),
            span('first', linkMarker + 1, linkMarker + 3, {
              groupId: `${block}:first`,
              priority: 5,
              reveal: 'never',
            }),
            span('second', competing, competing + 2, {
              groupId: `${block}:first`,
              priority: 5,
              reveal: 'never',
            }),
            span('competing', competing + 1, competing + 3, {
              groupId: `${block}:second`,
              reveal: 'never',
            }),
            span('third', third, third + 2, { groupId: `${block}:second`, reveal: 'never' }),
            span('fourth', fourth, fourth + 2, { groupId: `${block}:second`, reveal: 'never' }),
          ]
        }
        const measure = (lines: number, mode: 'plain' | 'prose' | 'selection') => {
          const editor = new Editor(host, { wordWrap: true, wordWrapBreak: 'word' })
          try {
            const unit = mode === 'plain' ? 'export const plainLine = 42\n' : rich
            const count = mode === 'plain' ? lines : lines / 4
            const source = unit.repeat(count)
            editor.setText(source)
            const view = (
              editor as unknown as {
                view: import('../src/virtualization/virtualizedTextView').VirtualizedTextView
              }
            ).view
            if (mode !== 'plain')
              view.setInlineMap(
                createInlineMap(
                  core.createPieceTableSnapshot(source),
                  Array.from({ length: count }, (_, block) => candidatesFor(block)).flat(),
                ),
              )
            const samples: number[] = []
            const before = view.getProjectionDiagnostics()
            for (let tick = 0; tick < 520; tick += 1) {
              const row = tick % 16
              const target = tick % 2 ? linkMarker : bold
              const offset = row * unit.length + (mode === 'selection' ? target : 1)
              const start = performance.now()
              editor.setSelection(offset, offset + (mode === 'selection' ? 3 : 0), {
                reveal: false,
              })
              if (tick >= 20) samples.push(performance.now() - start)
            }
            samples.sort((left, right) => left - right)
            const after = view.getProjectionDiagnostics()
            return {
              lines,
              mode,
              p50Ms: samples[249],
              p95Ms: samples[474],
              wrapSummaries: after.summaryLinesMeasured - before.summaryLinesMeasured,
              projectionEntries: after.indexEntriesTouched - before.indexEntriesTouched,
            }
          } finally {
            editor.dispose()
          }
        }
        if (horizontal) {
          const editor = new Editor(host, { fontFamily: 'Arial', wordWrap: false })
          try {
            const source = 'AV and fi tabs\t'.repeat(1_000)
            editor.setText(source)
            const view = (
              editor as unknown as {
                view: import('../src/virtualization/virtualizedTextView').VirtualizedTextView
              }
            ).view
            const start = 400
            const end = source.length - 400
            view.setInlineMap(
              createInlineMap(core.createPieceTableSnapshot(source), [
                {
                  id: 'styled',
                  startIndex: start,
                  endIndex: end,
                  className: 'bench-box',
                  wrap: 'text',
                  reveal: 'never',
                  passthrough,
                  text: passthrough ? '' : source.slice(start, end),
                },
              ]),
            )
            view.setScrollMetrics(0, 480, 700, 36_000)
            const previous = view.getProjectionDiagnostics()
            const samples = Array.from({ length: 160 }, (_, tick) => {
              const start = performance.now()
              view.setScrollMetrics(0, 480, 700, 30_000 + (tick % 40) * 146)
              return performance.now() - start
            }).toSorted((a, b) => a - b)
            const after = view.getProjectionDiagnostics()
            return [
              {
                units: source.length,
                mode: 'horizontal',
                p50Ms: samples[79],
                p95Ms: samples[151],
                sourceBytesRead: after.sourceBytesRead - previous.sourceBytesRead,
              },
            ]
          } finally {
            editor.dispose()
          }
        }
        return [
          measure(100_000, 'plain'),
          measure(1_000, 'prose'),
          measure(5_000, 'prose'),
          measure(1_000, 'selection'),
          measure(5_000, 'selection'),
        ]
      },
      {
        entry: `/@fs${entry}`,
        coreEntry: `/@fs${resolve(import.meta.dir, '../../core/dist/index.js')}`,
        passthrough:
          process.env.SINGAPORE_DOM_ENTRY === undefined || process.argv.includes('--passthrough'),
        horizontal: process.argv.includes('--horizontal'),
      },
    )
    for (const run of runs) console.log(JSON.stringify(run))
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
