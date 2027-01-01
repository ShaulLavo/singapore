import { useMemoryFS, WASI } from 'uwasi'
import { expect, it } from 'vitest'
import { FileChangeType as Change } from 'vscode-languageserver-protocol'
import { ProjectFiles } from '../src/version7/files'

function read(project: ProjectFiles, path: string) {
  const node = project.fs.resolve(project.fs.ensureDir('/'), path.slice(1))
  return node?.type === 'file' ? new TextDecoder().decode(node.content) : undefined
}

it('updates the preopen in place, emitting only final changes with encoded local URIs', () => {
  const project = new ProjectFiles()
  const root = project.fs.lookup('/')
  const uri = 'file:///src/a%20%23%CE%B2.ts'
  const path = '/src/a #β.ts'
  const original = { path: 'src\\a #β.ts', text: '💡 café' }
  expect(project.fs.getPreopenPaths()).toEqual(['/'])
  expect(project.replace([original])).toEqual([{ uri, type: Change.Created }])
  expect(read(project, path)).toBe(original.text)
  const first = project.fs.lookup(path)
  expect(project.upsert([{ path: uri, text: 'transient' }, original])).toEqual([])
  expect(project.replace([original])).toEqual([])
  expect(project.fs.lookup(path)).toBe(first)
  for (const text of ['updated', '']) {
    expect(project.upsert([{ path: uri, text }])).toEqual([{ uri, type: Change.Changed }])
    expect(read(project, path)).toBe(text)
  }
  expect(project.replace([])).toEqual([{ uri, type: Change.Deleted }])
  expect(project.remove([path, 'absent/file.ts'])).toEqual([])
  expect(project.fs.lookup('/src')).toBeNull()
  expect(project.fs.lookup('/')).toBe(root)
})

it('pages through UTF-8 directory entries on a root descriptor opened before the seed', () => {
  const project = new ProjectFiles()
  const wasi = new WASI({ features: [useMemoryFS({ withFileSystem: project.fs })] })
  const memory = new WebAssembly.Memory({ initial: 1 })
  wasi.setInstance({ exports: { memory } })
  const { fd_readdir: readDirectory } = wasi.wasiImport
  if (typeof readDirectory !== 'function') throw new Error('Missing WASI fd_readdir')
  const files = ['café.ts', 'β.ts', '資料.ts'].map((path) => ({ path, text: '' }))
  project.replace(files)
  const expected = ['.', '..', 'dev'].concat(files.map(({ path }) => path))
  // One complete Preview 1 dirent fits per page. Resume at its next cookie.
  const rootFd = 3
  const headerBytes = 24
  const nameLengthOffset = 16
  const pageBytes = 40
  const success = 0
  const view = new DataView(memory.buffer)
  const names: string[] = []
  let cookie = 0n
  for (let i = 0; i < expected.length; i++) {
    expect(readDirectory(rootFd, 0, pageBytes, cookie, pageBytes)).toBe(success)
    const length = view.getUint32(nameLengthOffset, true)
    const name = new Uint8Array(memory.buffer, headerBytes, length)
    names.push(new TextDecoder().decode(name))
    cookie = view.getBigUint64(0, true)
  }
  expect(new Set(names)).toEqual(new Set(expected))
  expect(readDirectory(rootFd, 0, pageBytes, cookie, pageBytes)).toBe(success)
  expect(view.getUint32(pageBytes, true)).toBe(0)
})

it('keeps a leading U+FEFF in scripts after the decoder drops one, but not before a shebang or JSON', () => {
  const mark = '\uFEFF'
  const project = new ProjectFiles()
  // read decodes like the command, which consumes one mark.
  const rows = [
    { path: '/a.ts', text: 'let a', decoded: mark + 'let a' },
    { path: '/view.JSX', text: 'let b', decoded: mark + 'let b' },
    { path: '/bin.mts', text: '#!/usr/bin/env node', decoded: '#!/usr/bin/env node' },
    { path: '/tsconfig.json', text: '{}', decoded: '{}' },
  ]
  const files = rows.map(({ path, text }) => ({ path, text: mark + text }))
  const decoded = () => rows.map(({ path }) => read(project, path))
  project.replace(files)
  expect(decoded()).toEqual(rows.map((row) => row.decoded))
  project.upsert(files.map(({ path, text }) => ({ path, text: text + ' ' })))
  expect(decoded()).toEqual(rows.map((row) => row.decoded + ' '))
})

it('can exchange a directory for a file and then recreate the directory', () => {
  const project = new ProjectFiles()
  const file = { path: 'asset', text: 'file' }
  const child = { path: 'asset/util/mod.ts', text: 'nested' }
  project.replace([child])
  project.replace([file])
  expect(read(project, '/asset')).toBe(file.text)
  project.replace([child])
  expect(read(project, '/asset/util/mod.ts')).toBe(child.text)
  expect(() => project.upsert([file])).toThrow(RangeError)
  expect(read(project, '/asset/util/mod.ts')).toBe(child.text)
})

it('keeps a supplied alias linked to its canonical bytes only while both names exist', () => {
  const path = '/repo/src/lib.ts'
  const alias = '/repo/node_modules/lib/index.ts'
  const project = new ProjectFiles({ [alias]: path })
  const logical = { path: alias, text: 'fallback' }
  const source = { path, text: 'source' }
  project.replace([logical, source])
  expect(project.fs.lookup(alias)).toMatchObject({
    type: 'symlink',
    target: expect.not.stringMatching(/^\//),
  })
  expect(read(project, alias)).toBe(source.text)
  expect(project.upsert([{ path, text: 'new' }])).toEqual([
    { uri: 'file://' + path, type: Change.Changed },
    { uri: 'file://' + alias, type: Change.Changed },
  ])
  expect(read(project, alias)).toBe('new')
  project.remove([path])
  expect(read(project, path)).toBeUndefined()
  expect(read(project, alias)).toBe(logical.text)
  project.upsert([source])
  expect(read(project, alias)).toBe(source.text)
  expect(project.remove([alias])).toEqual([{ uri: 'file://' + alias, type: Change.Deleted }])
  expect(read(project, path)).toBe(source.text)
  expect(read(project, alias)).toBeUndefined()
})

it('applies writes through a supplied alias even in a batch that adds another file', () => {
  const project = new ProjectFiles({ 'link.ts': 'src/lib.ts' })
  project.replace([
    { path: 'link.ts', text: 'old' },
    { path: 'src/lib.ts', text: 'old' },
  ])
  project.upsert([{ path: 'link.ts', text: 'first' }])
  expect(read(project, '/src/lib.ts')).toBe('first')
  project.upsert([
    { path: 'link.ts', text: 'second' },
    { path: 'new.ts', text: '' },
  ])
  expect(read(project, '/src/lib.ts')).toBe('second')
  expect(read(project, '/link.ts')).toBe('second')
})

it('lets real dependencies shadow individual package aliases until deleted', () => {
  const project = new ProjectFiles()
  const manifest = { path: '/core/package.json', text: '{"name":"@ui/theme"}' }
  const source = { path: '/core/src/theme.ts', text: 'light' }
  const path = '/node_modules/@ui/theme/src/theme.ts'
  const uri = 'file:///node_modules/%40ui/theme/src/theme.ts'
  project.replace([source, manifest])
  expect(project.fs.lookup(path)).toMatchObject({ type: 'symlink', ino: expect.any(BigInt) })
  expect(read(project, path)).toBe(source.text)
  expect(project.upsert([{ path, text: source.text }])).toEqual([{ uri, type: Change.Changed }])
  expect(project.fs.lookup(path)?.type).toBe('file')
  expect(project.upsert([{ path, text: 'dark' }])).toEqual([{ uri, type: Change.Changed }])
  expect(project.upsert([{ ...source, text: 'dim' }])).toEqual([
    { uri: 'file:///core/src/theme.ts', type: Change.Changed },
  ])
  expect(read(project, path)).toBe('dark')
  expect(read(project, '/node_modules/@ui/theme/package.json')).toBe(manifest.text)
  expect(project.remove([path])).toEqual([{ uri, type: Change.Changed }])
  expect(read(project, path)).toBe('dim')
  project.upsert([{ ...manifest, text: '{"name":"palette"}' }])
  expect(project.fs.lookup('/node_modules/@ui')).toBeNull()
  expect(read(project, '/node_modules/palette/src/theme.ts')).toBe('dim')
  project.remove([manifest.path])
  expect(project.fs.lookup('/node_modules')).toBeNull()
})

it('treats inherited JavaScript names as ordinary path components', () => {
  const project = new ProjectFiles()
  const path = '/__proto__/constructor/toString'
  expect(project.fs.lookup('/constructor')).toBeNull()
  project.replace([
    { path, text: 'source' },
    { path: '/dev/__proto__', text: 'device' },
  ])
  expect(read(project, path)).toBe('source')
  expect(read(project, '/dev/__proto__')).toBe('device')
  project.replace([])
  expect(project.fs.lookup('/__proto__')).toBeNull()
  expect(project.fs.getDevNull().type).toBe('character')
})

it('rejects paths escaping the root before applying the batch and ignores unsafe package names', () => {
  const project = new ProjectFiles()
  const source = { path: '/core/value.ts', text: 'kept' }
  project.replace([source, { path: '/core/package.json', text: '{"name":"../../outside"}' }])
  expect(project.fs.lookup('/outside')).toBeNull()
  for (const path of ['../evil', 'file:///%2E%2E/evil', '/dev/null', '/bad\0name', '/']) {
    expect(() => project.replace([{ path, text: 'bad' }])).toThrow(RangeError)
    expect(() => new ProjectFiles({ alias: path })).toThrow(RangeError)
  }
  expect(() => new ProjectFiles({ a: 'b', b: 'a' })).toThrow(RangeError)
  expect(read(project, source.path)).toBe(source.text)
})

it.each(['/src/package.json', '/src/metadata.json'])(
  'mounts a linked manifest from %s under its current name and restores its fallback on removal',
  (path) => {
    const source = { path, text: '{"name":"old"}' }
    const alias = { path: '/link/package.json', text: source.text }
    const project = new ProjectFiles({ [alias.path]: source.path })
    project.replace([source, alias, { path: '/link/index.ts', text: 'export {}' }])
    const next = { ...source, text: '{"name":"new"}' }
    const events = project.upsert([next])
    expect(read(project, alias.path)).toBe(next.text)
    expect(read(project, '/node_modules/new/index.ts')).toBe('export {}')
    expect(project.fs.lookup('/node_modules/old')).toBeNull()
    expect(events).toContainEqual({
      uri: 'file:///node_modules/old/index.ts',
      type: Change.Deleted,
    })
    project.remove([source.path])
    expect(read(project, '/node_modules/old/index.ts')).toBe('export {}')
    expect(project.fs.lookup('/node_modules/new')).toBeNull()
  },
)
