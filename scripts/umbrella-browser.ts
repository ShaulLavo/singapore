import { copyFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'vite'

const fixtures = join(import.meta.dirname, 'fixtures', 'umbrella')

export async function buildPackedUmbrellaBrowser(
  root: string,
  framework: 'react' | 'solid',
): Promise<void> {
  await copyFile(join(fixtures, 'entry.mjs'), join(root, 'entry.mjs'))
  await copyFile(join(fixtures, `${framework}.mjs`), join(root, 'framework.mjs'))
  await writeFile(
    join(root, 'index.html'),
    [
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>Singapore fixture</title>',
      '<style>main{max-width:600px}main:not([data-composer])>div{height:220px}</style>',
      '<main></main><script type="module" src="/entry.mjs"></script>',
    ].join('\n'),
  )
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    worker: { format: 'es' },
  })
}

export async function copyUmbrellaBrowserDriver(to: string): Promise<string> {
  const driver = join(to, 'umbrella-browser.mjs')
  await copyFile(join(fixtures, 'browser.mjs'), driver)
  return driver
}
