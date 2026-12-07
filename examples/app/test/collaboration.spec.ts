import { test, expect, type Page } from '@playwright/test'

interface ObservedPacket {
  readonly sender: string
  readonly to?: string
  readonly sentAt: number
  readonly payloadType: string
  readonly messageType?: string
}

declare global {
  interface Window {
    collaborationResources?: () => { intervals: number; channels: number }
    failBroadcast?: (message: string | undefined, index?: number) => void
    observedBroadcastPackets?: () => readonly ObservedPacket[]
  }
}

function collaborationResources() {
  if (!window.collaborationResources) throw new Error('The resource tracker was not installed')
  return window.collaborationResources()
}

test('participants, hosts and the final peer can leave the example', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/collaboration.html')
  await page.locator('#start').click()
  await expect(page.locator('.peer-header span').filter({ hasText: '2 peers' })).toHaveCount(2)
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
  const observed: ObservedPacket[] = []
  let nextChannel = 0
  const Channel = window.BroadcastChannel
  window.BroadcastChannel = class extends Channel {
    private readonly index = nextChannel++
    override postMessage(message: unknown) {
      const failure = failures.get(this.index)
      if (failure) throw new TypeError(failure)
      super.postMessage(message)
    }
  }
  const decoder = new TextDecoder()
  const recordDecryptedPacket = (algorithm: AlgorithmIdentifier, plaintext: ArrayBuffer): void => {
    const aad = (algorithm as AesGcmParams).additionalData
    if (!aad || !ArrayBuffer.isView(aad)) return
    try {
      const meta = JSON.parse(
        decoder.decode(new Uint8Array(aad.buffer, aad.byteOffset, aad.byteLength)),
      ) as readonly unknown[]
      const payload = JSON.parse(decoder.decode(new Uint8Array(plaintext))) as {
        readonly type?: string
        readonly to?: string
        readonly message?: { readonly type?: string }
      }
      const sender = typeof meta[2] === 'string' ? meta[2] : ''
      const sentAt = typeof meta[5] === 'number' ? meta[5] : 0
      if (!sender || typeof payload.type !== 'string') return
      const entry: ObservedPacket = {
        sender,
        to: payload.to,
        sentAt,
        payloadType: payload.type,
        messageType: payload.message?.type,
      }
      // Wait two microtasks so RoomCrypto.open and BroadcastTransport.receive accept the packet.
      queueMicrotask(() => {
        queueMicrotask(() => observed.push(entry))
      })
    } catch {
      // Ignore non-JSON decryptions.
    }
  }
  const subtle = crypto.subtle
  const originalDecrypt = subtle.decrypt.bind(subtle)
  subtle.decrypt = async (algorithm, key, data) => {
    const plaintext = await originalDecrypt(algorithm, key, data)
    recordDecryptedPacket(algorithm, plaintext)
    return plaintext
  }
  window.observedBroadcastPackets = () => observed.slice()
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

async function readPeerPrefixes(page: Page): Promise<{
  readonly hostPrefix: string
  readonly participantPrefix: string
}> {
  const peers = await page.locator('.peer').evaluateAll((els) =>
    els.map((el) => ({
      label: el.querySelector('.peer-header strong')?.textContent ?? '',
      role: el.querySelector('.peer-header span')?.textContent ?? '',
    })),
  )
  const extractPrefix = (label: string) => label.split('·').at(-1)?.trim() ?? ''
  const host = peers.find((p) => p.role.includes('Ordering host'))
  const participant = peers.find((p) => p.role.includes('Participant'))
  const hostPrefix = host ? extractPrefix(host.label) : ''
  const participantPrefix = participant ? extractPrefix(participant.label) : ''
  if (!hostPrefix || !participantPrefix) {
    throw new Error(`Expected host and participant peers, got ${JSON.stringify(peers)}`)
  }
  return { hostPrefix, participantPrefix }
}

async function failingBroadcastExample(page: Page) {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00.000Z') })
  await page.addInitScript(installFailingBroadcast)
  await page.goto('/collaboration.html')
  // Pause the fake clock before mounting peers so neither the 1,000 ms session pulse
  // nor the 2,000 ms broadcast timeout can age across startup or wall-clock drift.
  await page.clock.pauseAt(new Date('2026-01-01T01:00:00.000Z'))
  await page.locator('#start').click()
  await expect
    .poll(async () => {
      await page.clock.runFor(50)
      return page.locator('.peer-header span').filter({ hasText: '2 peers' }).count()
    })
    .toBe(2)
  const failBroadcast = (message: string | undefined, index?: number) =>
    page.evaluate(
      ({ error, channel }) => {
        if (!window.failBroadcast)
          throw new Error('The broadcast failure fixture was not installed')
        window.failBroadcast(error, channel)
      },
      { error: message, channel: index },
    )
  const { hostPrefix, participantPrefix } = await readPeerPrefixes(page)
  // Drive one fresh broadcast announcement accepted in both directions at the paused timestamp.
  const announceMarker = await page.evaluate(() => ({
    index: window.observedBroadcastPackets?.().length ?? 0,
    now: Date.now(),
  }))
  await failBroadcast(undefined)
  await expect
    .poll(async () => {
      const packets = await page.evaluate(
        (start) => (window.observedBroadcastPackets?.() ?? []).slice(start),
        announceMarker.index,
      )
      const freshAnnounces = packets.filter(
        (pkt) => pkt.payloadType === 'announce' && pkt.sentAt >= announceMarker.now,
      )
      return (
        freshAnnounces.some((pkt) => pkt.sender.startsWith(hostPrefix)) &&
        freshAnnounces.some((pkt) => pkt.sender.startsWith(participantPrefix))
      )
    })
    .toBe(true)
  // Advance one 50 ms pulse step and verify a newly sent HOST_PULSE is accepted by the participant.
  const pulseMarker = await page.evaluate(() => ({
    index: window.observedBroadcastPackets?.().length ?? 0,
    now: Date.now(),
  }))
  await page.clock.runFor(50)
  await expect
    .poll(async () => {
      const packets = await page.evaluate(
        (start) => (window.observedBroadcastPackets?.() ?? []).slice(start),
        pulseMarker.index,
      )
      return packets.some(
        (pkt) =>
          pkt.payloadType === 'message' &&
          pkt.messageType === 'HOST_PULSE' &&
          pkt.sentAt > pulseMarker.now &&
          pkt.sender.startsWith(hostPrefix) &&
          Boolean(pkt.to?.startsWith(participantPrefix)),
      )
    })
    .toBe(true)
  await expect(page.locator('.peer-header span').filter({ hasText: '2 peers' })).toHaveCount(2)
  return failBroadcast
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
  // Advance past the 1,000 ms session suspicion timeout while broadcasts fail so the participant enters waiting.
  await page.clock.runFor(1200)
  await expect(page.locator('.peer-header span').filter({ hasText: /^waiting$/ })).toHaveCount(1)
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
