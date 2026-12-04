import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '../../packages/editor/node_modules/vitest/dist/index.js'

const app = resolve(import.meta.dirname, '../../examples/app')

function stopWebServer(output: string): void {
  const pid = Number(output.match(/app-cache-test-server:(\d+)/)?.[1])
  if (!Number.isSafeInteger(pid) || pid <= 0) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error
  }
}

async function checkCacheCleanup(scratch: string): Promise<void> {
  const config = join(scratch, 'playwright.config.mts')
  const cli = createRequire(join(app, 'package.json')).resolve('@playwright/test/cli')
  writeFileSync(
    config,
    `
import config from ${JSON.stringify(join(app, 'playwright.config.ts'))}
export default {
  ...config,
  testDir: ${JSON.stringify(join(app, 'test'))},
  outputDir: ${JSON.stringify(join(scratch, 'playwright-output'))},
  webServer: {
    ...config.webServer,
    cwd: ${JSON.stringify(app)},
    stdout: 'pipe',
    command: 'echo app-cache-test-server:$$ && ' + config.webServer.command,
  },
}
`,
  )
  const runner = spawn(
    'node',
    [
      cli,
      'test',
      '--config',
      config,
      '--project',
      'chromium',
      '--workers=1',
      '-g',
      'routes real keyboard typing after clicking the editor surface',
    ],
    {
      cwd: app,
      env: {
        ...process.env,
        TMPDIR: scratch,
        SINGAPORE_APP_E2E_PORT: undefined,
        SINGAPORE_RUN_TMP_APP_E2E_VITE: undefined,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let output = ''
  runner.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk
  })
  runner.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk
  })
  const closed = once(runner, 'close', { signal: AbortSignal.timeout(55_000) })
  let stopped = false
  try {
    await expect.poll(() => output, { timeout: 30_000 }).toMatch(/Local:.*127\.0\.0\.1/)
    const [cacheName] = readdirSync(scratch).filter((name) =>
      name.startsWith('singapore-app-e2e-vite-'),
    )
    expect(cacheName).toBeDefined()
    expect(runner.kill('SIGTERM')).toBe(true)
    const [code] = await closed
    expect(existsSync(join(scratch, cacheName))).toBe(false)
    expect(code).toBe(130)
    stopped = true
  } finally {
    if (!stopped) stopWebServer(output)
    if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL')
    await closed.catch(() => undefined)
  }
}

test.skipIf(process.platform === 'win32')(
  'SIGTERM discards the app Playwright Vite cache',
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'sg-app-cache-test-'))
    try {
      await checkCacheCleanup(scratch)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  },
  60_000,
)
