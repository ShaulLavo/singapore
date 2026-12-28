import { test, expect, type Page } from '@playwright/test'

declare global {
  interface Window {
    collaborationResources?: () => { intervals: number; channels: number }
    failBroadcast?: (message: string | undefined, index?: number) => void
    broadcastChannels?: () => number
    drainBroadcastInbound?: () => Promise<void>
  }
}

function collaborationResources() {
  if (!window.collaborationResources) throw new Error('The resource tracker was not installed')
  return window.collaborationResources()
}

test('participants, hosts and the final peer can leave the example', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.goto('/collaboration.html')
  await page.locator('#start').click()
  await expect(page.locator('.peer-header span').filter({ hasText: '2 peers' })).toHaveCount(2)
  const handle = page.getByRole('separator', { name: 'Resize collaboration panes' })
  const first = page.locator('.peer').first()
  const width = () => first.evaluate((el) => el.clientWidth)
  const before = await width()
  await handle.press('ArrowRight')
  await expect.poll(width).toBeGreaterThan(before)
  const participant = page
    .locator('.peer')
    .filter({ has: page.locator('span', { hasText: 'Participant' }) })
  await participant.getByRole('button', { name: 'Leave session' }).click()
  await expect(page.locator('.peer-header span').filter({ hasText: /^left$/ })).toHaveCount(1)
  const host = page
    .locator('.peer')
    .filter({ has: page.locator('span', { hasText: 'Ordering host' }) })
  await expect(host.locator('.peer-header span')).toContainText('1 peers')
  await host.getByRole('button', { name: 'Leave session' }).click()
  await expect(page.locator('.peer-header span').filter({ hasText: 'left' })).toHaveCount(2)
  expect(errors).toEqual([])
})

test('peers with the same base names have distinct visible names across tabs', async ({ page }) => {
  await page.goto('/collaboration.html')
  await page.locator('#start').click()
  await expect(page.locator('.peer-header span').filter({ hasText: '2 peers' })).toHaveCount(2)
  const other = await page.context().newPage()
  try {
    await other.goto(await page.locator('#invitation').inputValue())
    await other.locator('#start').click()
    await expect(page.locator('.peer-header span').filter({ hasText: '4 peers' })).toHaveCount(2)
    const names = (await page.locator('.peer-header strong').allTextContents()).concat(
      await other.locator('.peer-header strong').allTextContents(),
    )
    expect(new Set(names).size).toBe(4)
    for (const name of names) expect(name).toMatch(/^Peer (one|two) · [\da-f]{8}$/)
  } finally {
    await other.close()
  }
})

test('the host hands off to its connected successor', async ({ page }) => {
  await page.goto('/collaboration.html')
  await page.locator('#start').click()
  await expect(page.locator('.peer-header span').filter({ hasText: '2 peers' })).toHaveCount(2)
  await page
    .locator('.peer')
    .filter({ has: page.locator('span', { hasText: 'Ordering host' }) })
    .getByRole('button', { name: 'Leave session' })
    .click()
  await expect(page.locator('.peer-header span').filter({ hasText: 'left' })).toHaveCount(1)
  await expect(page.locator('.peer-header span').filter({ hasText: 'Ordering host' })).toHaveCount(
    1,
  )
})

test('failed setup releases its intervals, channels and editor before retry', async ({ page }) => {
  await page.addInitScript(() => {
    const active = new Set<number>()
    const channels = new Set<BroadcastChannel>()
    const browser: Window = window
    const interval = browser.setInterval.bind(browser)
    const clear = browser.clearInterval.bind(browser)
    browser.setInterval = (handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      const timer = interval(handler, timeout, ...args)
      active.add(timer)
      return timer
    }
    browser.clearInterval = (timer) => {
      if (timer !== undefined) active.delete(timer)
      clear(timer)
    }
    const Channel = window.BroadcastChannel
    window.BroadcastChannel = class extends Channel {
      constructor(name: string) {
        super(name)
        channels.add(this)
      }
      override close() {
        channels.delete(this)
        super.close()
      }
    }
    window.collaborationResources = () => ({ intervals: active.size, channels: channels.size })
  })
  await page.goto('/collaboration.html')
  await page.locator('#signaling').fill('https://invalid.example')
  await page.locator('#admission').fill('fixture-member-token')
  const baseline = await page.evaluate(collaborationResources)
  await page.locator('#start').click()
  await expect(page.locator('#status')).toContainText('ws')
  await expect(page.locator('.peer')).toHaveCount(0)
  expect(await page.evaluate(collaborationResources)).toEqual(baseline)
  await page.locator('#signaling').fill('')
  await page.locator('#start').click()
  await expect(page.locator('.peer-header span').filter({ hasText: '2 peers' })).toHaveCount(2)
})

function installFailingBroadcast(): void {
  const heartbeat = new Set<() => void>()
  const browser: Window = window
  const interval = browser.setInterval.bind(browser)
  browser.setInterval = (handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    if (timeout === 500 && typeof handler === 'function') heartbeat.add(() => handler(...args))
    return interval(handler, timeout, ...args)
  }
  const failures = new Map<number, string>()
  let nextChannel = 0
  let pendingDecrypts = 0
  let completedDecrypts = 0
  const Channel = window.BroadcastChannel
  window.BroadcastChannel = class extends Channel {
    private readonly index = nextChannel++
    private messageHandler: ((this: BroadcastChannel, ev: MessageEvent) => unknown) | null = null
    override get onmessage() {
      return this.messageHandler
    }
    override set onmessage(
      handler: ((this: BroadcastChannel, ev: MessageEvent) => unknown) | null,
    ) {
      this.messageHandler = handler
      super.onmessage = handler
        ? (event) => {
            if (failures.has(this.index)) return
            handler.call(this, event)
          }
        : null
    }
    override postMessage(message: unknown) {
      const failure = failures.get(this.index)
      if (failure) throw new TypeError(failure)
      super.postMessage(message)
    }
  }
  const subtle = crypto.subtle
  const originalDecrypt = subtle.decrypt.bind(subtle)
  const idleWaiters = new Set<() => void>()
  subtle.decrypt = async (algorithm, key, data) => {
    pendingDecrypts++
    try {
      return await originalDecrypt(algorithm, key, data)
    } finally {
      pendingDecrypts--
      completedDecrypts++
      if (pendingDecrypts === 0) {
        for (const wake of idleWaiters) wake()
        idleWaiters.clear()
      }
    }
  }
  const yieldMacrotask = () =>
    new Promise<void>((resolve) => {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => resolve()
      channel.port2.postMessage(null)
    })
  const waitDecryptsIdle = () =>
    pendingDecrypts === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          idleWaiters.add(resolve)
        })
  window.broadcastChannels = () => nextChannel
  window.drainBroadcastInbound = async () => {
    while (true) {
      await waitDecryptsIdle()
      const before = completedDecrypts
      await yieldMacrotask()
      await yieldMacrotask()
      if (pendingDecrypts === 0 && completedDecrypts === before) return
    }
  }
  window.failBroadcast = (message, index) => {
    for (let channel = 0; channel < nextChannel; channel++) {
      if (index !== undefined && index !== channel) continue
      if (message) failures.set(channel, message)
      else failures.delete(channel)
    }
    for (const [channel, announce] of Array.from(heartbeat).entries())
      if (index === undefined || index === channel) announce()
  }
}

async function failingBroadcastExample(page: Page) {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00.000Z') })
  await page.addInitScript(installFailingBroadcast)
  await page.goto('/collaboration.html')
  // Pause the fake clock before mounting peers so async Wasm/WebCrypto startup consumes
  // 0 ms of virtual time and neither the 1,000 ms pulse nor 2,000 ms broadcast timeout can drift.
  const startTime = Date.parse('2026-01-01T01:00:00.000Z')
  await page.clock.pauseAt(startTime)
  await page.locator('#start').click()
  await expect.poll(() => page.evaluate(() => window.broadcastChannels?.() ?? 0)).toBe(2)
  await expect
    .poll(async () => {
      await page.clock.runFor(50)
      return page.locator('.peer-header span').filter({ hasText: '2 peers' }).count()
    })
    .toBe(2)
  // Both peers mounted at startTime and stabilized within a few 50 ms virtual ticks,
  // leaving ample headroom under the 1,000 ms pulse and 2,000 ms broadcast timeouts.
  const elapsedMs = await page.evaluate((t0) => Date.now() - t0, startTime)
  expect(elapsedMs).toBeLessThan(500)
  return (message: string | undefined, index?: number) =>
    page.evaluate(
      ({ error, channel }) => {
        if (!window.failBroadcast)
          throw new Error('The broadcast failure fixture was not installed')
        window.failBroadcast(error, channel)
      },
      { error: message, channel: index },
    )
}

test('a connection error persists while its transport still fails', async ({ page }) => {
  const failBroadcast = await failingBroadcastExample(page)
  const status = page.locator('#status')
  await failBroadcast('Data channel failed')
  await expect(status).toHaveText('Data channel failed')
  await page.clock.runFor(100)
  await expect(status).toHaveText('Data channel failed')
  await page.clock.runFor(1000)
  await expect(status).toHaveText('Data channel failed')
})

test('connection errors are replaced and cleared only as their transports recover', async ({
  page,
}, testInfo) => {
  const failBroadcast = await failingBroadcastExample(page)
  const status = page.locator('#status')
  await failBroadcast('Peer connection stopped')
  await expect(status).toHaveText('Peer connection stopped')
  await failBroadcast('Data channel failed', 0)
  await expect(status).toHaveText('Data channel failed')
  await failBroadcast(undefined, 0)
  await expect(status).toHaveText('Peer connection stopped')
  await page.clock.runFor(100)
  await expect(status).toHaveText('Peer connection stopped')
  await failBroadcast(undefined, 1)
  await expect(status).toHaveText('Session ready. Share the invitation link to add peers.')
  await page
    .locator('.peer')
    .filter({ has: page.locator('span', { hasText: 'Ordering host' }) })
    .getByRole('button', { name: 'Leave session' })
    .click()
  await expect
    .poll(async () => {
      await page.clock.runFor(100)
      return page.locator('.peer-header span').allTextContents()
    })
    .toEqual(expect.arrayContaining(['left', 'Ordering host · 1 peers']))
  await expect(status).toHaveText('Session ready. Share the invitation link to add peers.')
  await page.screenshot({ path: testInfo.outputPath('recovered.png') })
})

test('clearing transport errors while a peer is waiting replaces the stale error with a reconnecting status', async ({
  page,
}) => {
  const failBroadcast = await failingBroadcastExample(page)
  const status = page.locator('#status')
  await failBroadcast('Peer connection stopped')
  await expect(status).toHaveText('Peer connection stopped')
  // Cut off new receives (via onmessage while failing) and drain all already-queued inbound
  // decryptions at the paused timestamp so no pre-failure pulse can land mid-advance.
  await page.evaluate(async () => {
    if (!window.drainBroadcastInbound) throw new Error('Broadcast drain helper not installed')
    await window.drainBroadcastInbound()
  })
  // Step virtual time in 100 ms increments until the participant crosses the 1,000 ms suspicion timeout.
  await expect
    .poll(
      async () => {
        await page.clock.runFor(100)
        return page
          .locator('.peer-header span')
          .filter({ hasText: /^waiting$/ })
          .count()
      },
      { intervals: [10] },
    )
    .toBe(1)
  // Recover both transports: the stale error must clear to Connecting peers… (not ready while still waiting).
  await failBroadcast(undefined)
  await expect(status).toHaveText('Connecting peers…')
  // Advancing the session clock lets peers re-stabilize and return to the ready status.
  await expect
    .poll(async () => {
      await page.clock.runFor(100)
      return status.textContent()
    })
    .toBe('Session ready. Share the invitation link to add peers.')
})

test('the ready example displays a usable invitation without a broker token', async ({ page }) => {
  await page.goto('/collaboration.html')
  await page.locator('#admission').fill('private-broker-token')
  await page.locator('#start').click()
  await expect(page.locator('#status')).toContainText('Share the invitation link')
  const invitation = page.locator('#invitation')
  await expect(invitation).toBeVisible()
  const value = await invitation.inputValue()
  expect(value).not.toBe('')
  expect(value).not.toContain('private-broker-token')
  const url = new URL(value)
  expect(url.search).toBe('')
  expect(new URLSearchParams(url.hash.slice(1)).has('secret')).toBe(true)
})
