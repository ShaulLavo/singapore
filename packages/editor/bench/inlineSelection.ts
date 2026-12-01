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
            '<!doctype html><meta charset="utf-8"><div id="host" style="display:flex;width:700px;height:480px"></div>',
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
    const runs = await page.evaluate(
      async ({ entry, coreEntry }) => {
        const { Editor, createInlineMap } = (await import(entry)) as typeof import('../src/index')
        const core = (await import(coreEntry)) as typeof import('@singapore-editor/core')
        const host = document.querySelector<HTMLElement>('#host')!
        const measure = (lines: number, mode: 'plain' | 'prose' | 'selection') => {
          const editor = new Editor(host, { wordWrap: true, wordWrapBreak: 'word' })
          try {
            const unit =
              mode === 'plain' ? 'export const plainLine = 42\n' : 'plain line\n**bold** text\n'
            const source = unit.repeat(lines)
            editor.setText(source)
            if (mode !== 'plain') {
              const specs = Array.from({ length: lines }, (_, row) => {
                const start = row * unit.length + 'plain line\n'.length
                const groupId = String(row)
                return [
                  { id: `open:${row}`, groupId, startIndex: start, endIndex: start + 2, text: '' },
                  {
                    id: `close:${row}`,
                    groupId,
                    startIndex: start + 6,
                    endIndex: start + 8,
                    text: '',
                  },
                ]
              }).flat()
              editor.setInlineMap(createInlineMap(core.createPieceTableSnapshot(source), specs))
            }
            const view = (
              editor as unknown as {
                view: import('../src/virtualization/virtualizedTextView').VirtualizedTextView
              }
            ).view
            const samples: number[] = []
            const before = view.getProjectionDiagnostics()
            for (let tick = 0; tick < 520; tick += 1) {
              const row = tick % 16
              const offset =
                row * unit.length + (mode === 'selection' ? 'plain line\n**'.length : 1)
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
        return [
          measure(100_000, 'plain'),
          measure(500, 'prose'),
          measure(2_500, 'prose'),
          measure(500, 'selection'),
          measure(2_500, 'selection'),
        ]
      },
      {
        entry: `/@fs${entry}`,
        coreEntry: `/@fs${resolve(import.meta.dir, '../../core/dist/index.js')}`,
      },
    )
    for (const run of runs) console.log(JSON.stringify(run))
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
