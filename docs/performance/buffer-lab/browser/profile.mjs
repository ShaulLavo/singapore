import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { respond } from './host.mjs'
const require = createRequire(new URL('../../../../packages/editor/package.json', import.meta.url))
const { chromium } = require('@playwright/test')
const browser = await chromium.launch({ headless: true })
function scripts(layout) {
  const path = '.gen/profile-' + layout + '/bundle.'
  return { css: readFileSync(path + 'css', 'utf8'), js: readFileSync(path + 'js', 'utf8') }
}
async function capture(client, page, name) {
  await client.send('Profiler.enable')
  await client.send('Profiler.setSamplingInterval', { interval: 1000 })
  await client.send('Profiler.start')
  const result = await page.evaluate((n) => globalThis.bench(n), name)
  const { profile } = await client.send('Profiler.stop')
  await client.send('Profiler.disable')
  return { result, profile }
}
async function run(layout) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
  const client = await page.context().newCDPSession(page)
  const code = scripts(layout)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  try {
    await page.route('https://buffer.invalid/**', (route) => respond(route, code))
    await page.goto('https://buffer.invalid/')
    await page.evaluate(() => globalThis.bench('find-512'))
    const record = await capture(client, page, 'find-20000')
    assert.deepEqual(errors, [])
    const { result, profile } = record
    const samples = profile.samples.length
    const top = profile.nodes.toSorted((a, b) => b.hitCount - a.hitCount).slice(0, 12)
    const filename = '.gen/' + layout + '.profile.json.gz'
    writeFileSync(filename, gzipSync(JSON.stringify({ version: browser.version(), ...record })), {
      flag: 'wx',
    })
    console.log(
      layout,
      result,
      samples,
      top.map((n) => [n.callFrame.functionName, n.callFrame.lineNumber, n.hitCount]),
    )
  } finally {
    await client.detach()
    await page.close()
  }
}
try {
  await run('avl')
  await run('direct')
} finally {
  await browser.close()
}
