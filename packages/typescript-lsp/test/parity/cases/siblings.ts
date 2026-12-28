import { UPSERT_WORKSPACE_FILES } from '../../../src/worker/customMethods'
import type { ParityCase } from '../contract'
import { change, close, Code, diagnostic, open, publish, uri } from './checks'
import { navigation, target } from './navigation'

const eastPath = '/east/src/page.ts'
const westPath = '/west/src/page.ts'
const sharedPath = '/shared/product.ts'
const excluded = '/east/spec/fixture.ts'
const eastConfig = '/east/tsconfig.json'
const westConfig = '/west/tsconfig.json'

function config(strict: boolean, paths = {}) {
  return JSON.stringify({
    compilerOptions: { strict, paths, lib: ['es5'] },
    include: ['src/**/*.ts'],
  })
}

const shared = 'export const price = { units: 3 }'
const east = `import { price } from '../../shared/product'
import { base } from '@theme'
export function format(item) { return item }
export const initial: number = price.units
export const display = initial + base`
const west = `import { price as quote } from '../../shared/product'
import { base } from '@theme'
export function format(item) { return item }
export const current: number = quote.units
export const display = current + base`
const edited = west.replace("import { base } from '@theme'", 'const base = 2\n// unsaved')
const files = {
  [eastConfig]: config(false, { '@theme': ['./src/theme.ts'] }),
  [westConfig]: config(true),
  [eastPath]: east,
  [westPath]: west,
  [sharedPath]: shared,
  [excluded]: 'export const fixture: number = "error"',
  '/east/src/theme.ts': 'export const base = 1',
}

const member = target(sharedPath, shared, 'units')
const westUse = target(westPath, edited, 'units')
const alias = target(westPath, edited, 'quote.units', 'quote')
const westVersion = { [uri(westPath)]: 2 }

export const SIBLING_CASES: readonly ParityCase[] = [
  diagnostic('east resolves local path and permits implicit any', eastPath, [], (s) =>
    publish(s, files),
  ),
  diagnostic('west has no local mapping and checks implicit any', westPath, [
    Code.missingModule,
    Code.implicitAny,
  ]),
  diagnostic('excluded fixture closed', excluded, []),
  diagnostic('excluded fixture open', excluded, [Code.mismatch], (s) =>
    open(s, excluded, files[excluded]),
  ),
  diagnostic('excluded fixture closed again', excluded, [], (s) => close(s, excluded)),
  diagnostic('unsaved west import edit', westPath, [Code.implicitAny], async (s) => {
    await open(s, westPath, west)
    await change(s, westPath, edited)
  }),
].concat(
  navigation('units', westUse, member, [target(eastPath, east, 'units'), member, westUse], {
    versions: { [uri(eastPath)]: null, [uri(sharedPath)]: null, ...westVersion },
  }),
  navigation(
    'quote',
    alias,
    target(sharedPath, shared, 'price'),
    [target(westPath, edited, 'quote'), alias],
    { versions: westVersion },
  ),
  diagnostic('shared overlay seen from east', eastPath, [Code.mismatch], async (s) => {
    await open(s, sharedPath, shared)
    await change(s, sharedPath, shared.replace('3', '"three"'))
  }),
  diagnostic('shared overlay seen from west', westPath, [Code.mismatch, Code.implicitAny]),
  diagnostic('west relaxed with both overlays intact', westPath, [Code.mismatch], (s) =>
    publish(s, { [westConfig]: config(false) }, UPSERT_WORKSPACE_FILES),
  ),
  diagnostic('east unaffected by west reconfiguration', eastPath, [Code.mismatch]),
  diagnostic('west reverts to saved shared text', westPath, [], (s) => close(s, sharedPath)),
  diagnostic(
    'east mapping removed and strict enabled',
    eastPath,
    [Code.missingModule, Code.implicitAny],
    (s) => publish(s, { [eastConfig]: config(true) }, UPSERT_WORKSPACE_FILES),
  ),
  diagnostic('west unsaved text survives east reconfiguration', westPath, []),
  diagnostic(
    'west reverts to saved caller under relaxed config',
    westPath,
    [Code.missingModule],
    (s) => close(s, westPath),
  ),
)
