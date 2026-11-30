import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

export async function profileSourceMaps({ packages }) {
  const roots = await Promise.all(
    packages.map(({ buildDirectory }) => realpath(buildDirectory).catch(() => buildDirectory)),
  )
  return {
    name: 'editor-profile-source-maps',
    enforce: 'pre',
    async load(id) {
      if (!id.endsWith('.js') || !roots.some((root) => id.startsWith(root + sep))) return null
      const code = await readFile(id, 'utf8')
      if (!code.includes('//# sourceMappingURL=')) return null
      const map = JSON.parse(await readFile(`${id}.map`, 'utf8'))
      return { code, map }
    },
  }
}

export async function profileScenario({ cdp, directory, identity, run }) {
  if (!directory || identity.repetition < 0) return run()
  const name = `${identity.fixture}-${identity.scenario}-${identity.state}-${identity.repetition}`
  await mkdir(directory, { recursive: true })
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
  await cdp.send('Profiler.start')
  try {
    return await run()
  } finally {
    const { profile } = await cdp.send('Profiler.stop')
    await cdp.send('Profiler.disable')
    await writeFile(resolve(directory, `${name}.cpuprofile`), JSON.stringify(profile) + '\n')
  }
}
