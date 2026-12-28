import { close, Code, diagnostic, open, publish, remove } from './checks'

const canonical = '/linked/src/lib.ts'
const logical = '/linked/node_modules/pkg/index.ts'
const main = '/linked/main.ts'
const disk = 'export const value = 1'
const dirty = 'export const value: string = "dirty"'

export const CANONICAL_PATHS = { [logical]: canonical }

const files = {
  [canonical]: disk,
  [logical]: disk,
  [main]: 'import { value } from "./src/lib"; export const n: number = value',
  '/linked/node_modules/pkg/package.json': '{"types":"index.ts"}',
}

export const ALIAS_CASES = [logical, canonical].flatMap((first) => {
  const last = first === logical ? canonical : logical
  return [
    diagnostic(`${first} dirty overlay reaches importer`, main, [Code.mismatch], async (s) => {
      await publish(s, files)
      await open(s, first, dirty)
    }),
    diagnostic(`${last} overlay survives closing its peer`, main, [Code.mismatch], async (s) => {
      await open(s, last, dirty)
      await close(s, first)
    }),
    diagnostic(`closing ${last} restores canonical source`, main, [], (s) => close(s, last)),
    diagnostic(`deleting alias after closing ${last} leaves source`, main, [], (s) =>
      remove(s, logical),
    ),
  ]
})
