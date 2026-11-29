import { strict as assert } from 'node:assert'
import { cp, lstat, mkdir, readdir, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join, relative, resolve } from 'node:path'

const [consumerArg, capsuleArg] = process.argv.slice(2)
assert(consumerArg && capsuleArg, 'Supply a disposable Fregat source archive and the E056 capsule')

const consumer = await realpath(consumerArg)
const capsule = await realpath(capsuleArg)
assert(!(await present(join(consumer, '.git'))), 'Use a source archive outside any Fregat checkout')

const staged = join(consumer, 'node_modules/.singapore-e056')
await mkdir(staged)
await cp(join(capsule, 'node_modules'), join(staged, 'node_modules'), {
  recursive: true,
  verbatimSymlinks: true,
})
await cp(join(capsule, 'packages'), join(staged, 'packages'), {
  recursive: true,
  verbatimSymlinks: true,
})

const scope = '@singapore-editor'
const stagedPackages = await packageDirectories(join(staged, 'packages'))
const consumerModules = join(consumer, 'node_modules')
const bunStore = join(consumerModules, '.bun')
const bunSlots = (await packageDirectories(bunStore)).map((slot) => join(slot, 'node_modules'))
const workspaces = (await packageDirectories(join(consumer, 'apps')))
  .concat(await packageDirectories(join(consumer, 'packages')))
  .map((workspace) => join(workspace, 'node_modules'))
for (const modules of [consumerModules, join(bunStore, 'node_modules')].concat(
  workspaces,
  bunSlots,
))
  await linkScope(modules)

const web = createRequire(join(consumer, 'apps/web/package.json'))
const stagedCore = join(staged, 'packages/editor/dist/public/document.js')
const loadedCore = await realpath(web.resolve(`${scope}/core/document`))
assert.equal(loadedCore, stagedCore)
assert.deepEqual(
  await readFile(loadedCore),
  await readFile(join(capsule, 'packages/editor/dist/public/document.js')),
)
const hotkeys = await realpath(join(consumer, 'apps/web/node_modules/@shaulavo/hotkeys'))
const react = await realpath(join(consumer, 'apps/web/node_modules/react'))
const reactDom = await realpath(join(consumer, 'apps/web/node_modules/react-dom'))
assert.equal(
  await version(join(staged, 'packages/editor/node_modules/@shaulavo/hotkeys')),
  await version(hotkeys),
)
for (const path of stagedPackages) {
  await shareRuntime(path, '@shaulavo/hotkeys', hotkeys)
  await shareRuntime(path, 'react', react)
  await shareRuntime(path, 'react-dom', reactDom)
}
assert.equal(
  createRequire(loadedCore).resolve('@shaulavo/hotkeys'),
  web.resolve('@shaulavo/hotkeys'),
)
console.log(
  JSON.stringify({
    loadedCore: relative(consumer, loadedCore),
    packages: stagedPackages.length,
    hotkeys: await version(hotkeys),
    react: await version(react),
    reactDom: await version(reactDom),
  }),
)

async function linkScope(modules: string) {
  const directory = join(modules, scope)
  if (modules !== consumerModules && !(await present(directory))) return
  await mkdir(directory, { recursive: true })
  assert.equal(await realpath(directory), directory)
  for (const name of await readdir(directory))
    await rm(join(directory, name), { recursive: true, force: true })
  for (const path of stagedPackages) {
    const name = basename(path) === 'editor' ? 'core' : basename(path)
    const dest = join(directory, name)
    await symlink(relative(directory, path), dest, 'dir')
  }
}

async function shareRuntime(path: string, name: string, installed: string) {
  const link = join(path, 'node_modules', name)
  if (!(await present(link))) return
  assert((await lstat(link)).isSymbolicLink(), link)
  await rm(link)
  await symlink(relative(resolve(link, '..'), installed), link, 'dir')
}

async function version(root: string) {
  const manifest: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert(manifest && typeof manifest === 'object' && 'version' in manifest)
  assert(typeof manifest.version === 'string')
  return manifest.version
}

async function packageDirectories(root: string) {
  const entries = await readdir(root, { withFileTypes: true })
  return entries.filter((entry) => entry.isDirectory()).map((entry) => resolve(root, entry.name))
}

async function present(path: string) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}
