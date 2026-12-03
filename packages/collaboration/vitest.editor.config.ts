import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import { workspaceRoot } from '../../scripts/workspace-root.ts'

export default defineConfig({
  cacheDir: resolve(import.meta.dirname, 'node_modules/.vite-editor'),
  optimizeDeps: {
    include: [
      '@singapore-editor/plugin-ui > remark-gfm',
      '@singapore-editor/plugin-ui > remark-parse',
      '@singapore-editor/plugin-ui > remark-stringify',
      '@singapore-editor/plugin-ui > unified',
    ],
  },
  define: { __COLLABORATION_MEASURE__: JSON.stringify(Boolean(process.env.COLLABORATION_MEASURE)) },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    fs: { allow: [workspaceRoot] },
  },
  test: {
    ...browserTestTimeouts,
    include: ['test/editor*.browser.test.ts'],
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      viewport: { width: 1200, height: 650 },
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
      commands: {
        editorType: async ({ page }, text: string) => {
          await page.keyboard.type(text)
        },
        editorPaste: async ({ page, iframe }, text: string) => {
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
          await iframe
            .locator('body')
            .evaluate(async (_body, value) => navigator.clipboard.writeText(value), text)
          await page.keyboard.press('ControlOrMeta+V')
        },
        editorIME: async ({ page }, text: string, commit: boolean) => {
          const cdp = await page.context().newCDPSession(page)
          await cdp.send('Input.imeSetComposition', {
            text,
            selectionStart: text.length,
            selectionEnd: text.length,
          })
          if (commit) await cdp.send('Input.insertText', { text })
          await cdp.detach()
        },
        editorLook: async ({ iframe }, label: string) => {
          if (!process.env.COLLABORATION_EVIDENCE_DIR) return
          const directory = resolve(process.env.COLLABORATION_EVIDENCE_DIR)
          await mkdir(directory, { recursive: true })
          await iframe
            .locator('#collaboration-editors')
            .screenshot({ path: resolve(directory, `${label}.png`), animations: 'disabled' })
        },
        editorExperiment: async (_context, data: unknown) => {
          if (!process.env.COLLABORATION_EVIDENCE_DIR) return
          const directory = resolve(process.env.COLLABORATION_EVIDENCE_DIR)
          await mkdir(directory, { recursive: true })
          await writeFile(resolve(directory, 'experiment.json'), JSON.stringify(data, null, 2))
        },
      },
    },
  },
})
