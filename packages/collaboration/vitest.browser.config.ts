import { browserPollTimeout, browserTestTimeouts } from '../../scripts/browser-test-timeouts.ts'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import type { BrowserCommand } from 'vitest/node'
import type { PeerOptions, PeerSnapshot } from './test/peer.ts'
import { SessionPhase } from './src/sessionPhase.ts'
import { browserTestResponses } from '../../scripts/browser-test-responses.ts'
import { workspaceRoot } from '../../scripts/workspace-root.ts'

function startBroker(origin: string) {
  const broker = spawn(
    'bun',
    [fileURLToPath(new URL('./test/broker-process.ts', import.meta.url)), origin],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const url = new Promise<string>((resolve, reject) => {
    // @justification A child can emit neither readiness nor exit; this bounds startup failure,
    // while stdout readiness, error, and exit notifications each clear the deadline.
    const timeout = setTimeout(
      () => reject(new TypeError('Signaling test broker failed to start')),
      10_000,
    )
    let output = ''
    broker.stdout.on('data', (data: Buffer) => {
      output += data.toString()
      if (!output.includes('\n')) return
      clearTimeout(timeout)
      try {
        resolve(JSON.parse(output.trim()).url)
      } catch (error) {
        reject(error)
      }
    })
    broker.once('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    broker.once('exit', (code) => {
      clearTimeout(timeout)
      reject(new TypeError(`Signaling test broker exited with ${code}`))
    })
  })
  return url.then(
    (value) => ({ broker, url: value }),
    async (error: unknown) => {
      await stopBroker(broker)
      throw error
    },
  )
}

async function stopBroker(broker: ReturnType<typeof spawn>): Promise<void> {
  broker.kill('SIGTERM')
  if (broker.exitCode === null) await once(broker, 'exit')
}

const scenario: BrowserCommand<
  [kind: 'webrtc' | 'broadcast' | 'combined' | 'turn' | 'duplicate-webrtc' | 'duplicate-broadcast']
> = async ({ context, page }, kind) => {
  const origin = new URL(page.url()).origin
  const { broker, url } = await startBroker(origin)
  const pages: Awaited<ReturnType<typeof context.newPage>>[] = []
  try {
    const room = crypto.randomUUID()
    const secret = crypto.randomUUID() + crypto.randomUUID()
    const turn = JSON.parse(process.env.COLLABORATION_TEST_TURN ?? '[]') as RTCIceServer[]
    const count = kind === 'webrtc' ? 3 : 2
    for (let index = 0; index < count; index++) {
      const peerPage = await context.newPage()
      pages.push(peerPage)
      await peerPage.goto(`${origin}/test/peer.html`)
      await peerPage.waitForFunction(() => Boolean(window.collaborationPeer))
      const options: PeerOptions = {
        peer: kind.startsWith('duplicate-') ? 'shared-peer' : `peer-${index}`,
        room,
        secret,
        url,
        broadcast: kind === 'broadcast' || kind === 'combined' || kind === 'duplicate-broadcast',
        rtc: kind !== 'broadcast' && kind !== 'duplicate-broadcast',
        iceServers: kind === 'turn' ? turn : [],
        transportPolicy: kind === 'turn' ? 'relay' : 'all',
      }
      await peerPage.evaluate(
        (configuration) => window.collaborationPeer.start(configuration),
        options,
      )
    }
    const snapshots = () =>
      Promise.all(
        pages.map((peerPage) => peerPage.evaluate(() => window.collaborationPeer.snapshot())),
      )
    if (kind.startsWith('duplicate-')) {
      await Promise.all(
        pages.map((peerPage) =>
          peerPage.waitForFunction(
            () =>
              window.collaborationPeer
                .snapshot()
                .errors.some((error) => error.includes('Duplicate peer-session')),
            undefined,
            { timeout: browserPollTimeout },
          ),
        ),
      )
      return { before: [], after: await snapshots(), rejoined: [], texts: [], selectedPairs: [] }
    }
    const stable = async (depth: number) => {
      await Promise.all(
        pages.map((peerPage) =>
          peerPage.waitForFunction(
            ({ count, depth, stable }) => {
              const state = window.collaborationPeer.snapshot()
              return state.status === stable && state.members === count && state.depth === depth
            },
            { count, depth, stable: SessionPhase.stable },
            { timeout: 30_000 },
          ),
        ),
      )
    }
    await stable(0)
    const before = await snapshots()
    const texts = Array.from({ length: count }, (_, index) =>
      index === 0 ? `large-${'😀'.repeat(20_000)}` : `peer-${index}-edit`,
    )
    await Promise.all(
      pages.map((peerPage, index) =>
        peerPage.evaluate((text) => window.collaborationPeer.submit(text), texts[index]!),
      ),
    )
    await stable(count)
    const after = await snapshots()
    const selectedPairs = await Promise.all(
      pages.map((peerPage) =>
        peerPage.evaluate(() => window.collaborationPeer.selectedCandidatePairs()),
      ),
    )
    let rejoined: readonly PeerSnapshot[] = []
    if (kind === 'webrtc') {
      await pages[0]!.evaluate(() => window.collaborationPeer.stopRTC())
      await Promise.all(
        pages.slice(1).map((peerPage) =>
          peerPage.waitForFunction(
            (stable) => {
              const state = window.collaborationPeer.snapshot()
              return state.status === stable && state.members === 2 && state.host === 'peer-1'
            },
            SessionPhase.stable,
            { timeout: 30_000 },
          ),
        ),
      )
      await pages[0]!.evaluate(() => window.collaborationPeer.restartRTC())
      await stable(count)
      await pages[0]!.evaluate(() => window.collaborationPeer.submit('after-reconnect'))
      await stable(count + 1)
      rejoined = await snapshots()
    }
    return { before, after, rejoined, texts, selectedPairs }
  } finally {
    await Promise.allSettled(
      pages.map(async (peerPage) => {
        try {
          await peerPage.evaluate(() => window.collaborationPeer?.close())
        } finally {
          await peerPage.close()
        }
      }),
    )
    await stopBroker(broker)
  }
}

/**
 * One peer builds a history of large edits alone; a second peer then joins over WebRTC and must
 * download it to the same tip without the sender's link closing.
 */
const catchUp: BrowserCommand<[records: number, size: number]> = async (
  { context, page },
  records,
  size,
) => {
  const origin = new URL(page.url()).origin
  const { broker, url } = await startBroker(origin)
  const pages: Awaited<ReturnType<typeof context.newPage>>[] = []
  const room = crypto.randomUUID()
  const secret = crypto.randomUUID() + crypto.randomUUID()
  const join = async (index: number) => {
    const peerPage = await context.newPage()
    pages.push(peerPage)
    await peerPage.goto(`${origin}/test/peer.html`)
    await peerPage.waitForFunction(() => Boolean(window.collaborationPeer))
    const options: PeerOptions = {
      peer: `peer-${index}`,
      room,
      secret,
      url,
      broadcast: false,
      rtc: true,
      iceServers: [],
      transportPolicy: 'all',
    }
    await peerPage.evaluate(
      (configuration) => window.collaborationPeer.start(configuration),
      options,
    )
    return peerPage
  }
  const stable = async (peerPage: (typeof pages)[number], members: number, depth: number) => {
    try {
      await peerPage.waitForFunction(
        ({ members, depth, stable }) => {
          const state = window.collaborationPeer.snapshot()
          return state.status === stable && state.members === members && state.depth === depth
        },
        { members, depth, stable: SessionPhase.stable },
        { timeout: 60_000 },
      )
    } catch (error) {
      const states = await Promise.all(
        pages.map((candidate) =>
          candidate.evaluate(() => {
            const { text, offers, errors, ...rest } = window.collaborationPeer.snapshot()
            return {
              ...rest,
              textLength: text.length,
              offers: offers.length,
              errors: [...new Set(errors)],
            }
          }),
        ),
      )
      throw new Error(`Expected ${members} members at depth ${depth}: ${JSON.stringify(states)}`, {
        cause: error,
      })
    }
  }
  try {
    const host = await join(0)
    await stable(host, 1, 0)
    await host.evaluate(
      ({ records, size }) => {
        for (let index = 0; index < records; index++)
          window.collaborationPeer.submit(`${index}:${'é'.repeat(size)}`)
      },
      { records, size },
    )
    await stable(host, 1, records)
    const joiner = await join(1)
    await Promise.all([stable(host, 2, records), stable(joiner, 2, records)])
    return await Promise.all(
      pages.map((peerPage) => peerPage.evaluate(() => window.collaborationPeer.snapshot())),
    )
  } finally {
    await Promise.allSettled(
      pages.map(async (peerPage) => {
        try {
          await peerPage.evaluate(() => window.collaborationPeer?.close())
        } finally {
          await peerPage.close()
        }
      }),
    )
    await stopBroker(broker)
  }
}

export default defineConfig({
  plugins: [browserTestResponses()],
  server: { fs: { allow: [workspaceRoot] } },
  define: {
    __COLLABORATION_TURN_AVAILABLE__: JSON.stringify(Boolean(process.env.COLLABORATION_TEST_TURN)),
  },
  test: {
    ...browserTestTimeouts,
    include: ['test/**/*.browser.test.ts'],
    // Editor bindings use source aliases and native input/evidence commands in vitest.editor.config.ts.
    exclude: ['test/editor*.browser.test.ts'],
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      viewport: { width: 900, height: 650 },
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
      commands: {
        collaborationScenario: scenario,
        collaborationCatchUp: catchUp,
        presenceMotion: async ({ page }, reduced: boolean) => {
          await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
        },
      },
    },
  },
})
