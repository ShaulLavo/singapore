import { browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig, type Plugin } from 'vitest/config'
import type { BrowserCommand } from 'vitest/node'
import { browserTestResponses } from '../../scripts/browser-test-responses.ts'
import { workspaceRoot } from '../../scripts/workspace-root.ts'

// Outages live in the dev server, shared by every test file: a Playwright route resolves before
// the test frame's loader intercepts with it, so a request sent right after blocking could load.
const blocked = new Set<string>()
const held = new Map<string, { gate: Promise<void>; release: () => void; requested: boolean }>()

const grammarOutages: Plugin = {
  name: 'highlighting-test:grammar-outages',
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      // The catalog imports every language's descriptor. Only its lazy asset module may fail.
      const language = /\/([^/?]+)\.assets\.generated\.js$/.exec(
        request.url?.split('?', 1)[0] ?? '',
      )?.[1]
      if (!language) return next()
      if (blocked.has(language)) {
        response.statusCode = 503
        response.end()
        return
      }
      const pending = held.get(language)
      if (!pending) return next()
      pending.requested = true
      void pending.gate.then(() => next())
    })
  },
}

const blockRequests: BrowserCommand<[language: string]> = (_context, language) => {
  blocked.add(language)
}
const unblockRequests: BrowserCommand<[language: string]> = (_context, language) => {
  blocked.delete(language)
}
const holdRequests: BrowserCommand<[language: string]> = (_context, language) => {
  const { promise, resolve } = Promise.withResolvers<void>()
  held.set(language, { gate: promise, release: resolve, requested: false })
}
const requestHeld: BrowserCommand<[language: string]> = (_context, language) =>
  held.get(language)?.requested ?? false
const releaseRequests: BrowserCommand<[language: string]> = (_context, language) => {
  held.get(language)?.release()
  held.delete(language)
}
const commands = { blockRequests, unblockRequests, holdRequests, requestHeld, releaseRequests }

export default defineConfig({
  server: { fs: { allow: [workspaceRoot] } },
  test: {
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          include: ['test/**/*.test.ts'],
          exclude: ['test/**/*.browser.test.ts'],
        },
      },
      {
        // The real Tree-sitter worker, scope-compat WASM, and grammars.
        optimizeDeps: {
          exclude: ['web-tree-sitter', 'tree-sitter-md', '@shaulavo/tree-sitter-scope-compat'],
        },
        plugins: [browserTestResponses(), grammarOutages],
        test: {
          name: 'browser',
          ...browserTestTimeouts,
          include: ['test/**/*.browser.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            commands,
            instances: [{ browser: 'chromium' }],
          },
        },
      },
      {
        // Workers, WebAssembly and transfers in the other engines; run with `test:engines`.
        test: {
          name: 'engines',
          ...browserTestTimeouts,
          include: ['test/service.browser.test.ts', 'test/structure.browser.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [
              { browser: 'firefox', name: 'engines-firefox' },
              { browser: 'webkit', name: 'engines-webkit' },
            ],
          },
        },
      },
    ],
  },
})
