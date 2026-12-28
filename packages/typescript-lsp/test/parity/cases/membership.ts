import { UPSERT_WORKSPACE_FILES } from '../../../src/worker/customMethods'
import type { ParityCase } from '../contract'
import { close, Code, diagnostic, open, publish, remove } from './checks'
import { navigation, target } from './navigation'

const loose = '{"compilerOptions":{"strict":false}}'
const strict = '{"compilerOptions":{"strict":true}}'
const source = 'export function read(value) { return value }'
const web = '/web/main.ts'
const draft = '/web/draft.ts'
const child = '/web/tsconfig.json'
const parent = '/src/main.ts'
const script = '/tools/script.js'
const nested = {
  '/tsconfig.json': loose,
  [child]: strict,
  '/tools/jsconfig.json': '{"compilerOptions":{"checkJs":true}}',
  [script]: 'const n = "text"; n.notAStringMember()',
  [parent]: source,
  [web]: source,
}

const included = '/web/src/main.ts'
const generated = '/web/src/generated/out.ts'
const base = '/base.json'
const ambient = '/web/src/ambient.d.ts'
const declaration = 'declare const outside: number'
const inherited = {
  [base]: strict,
  [child]: '{"extends":"../base.json","include":["src/**/*.ts"],"exclude":["src/generated"]}',
  [included]: 'export function read(arg) { return arg + outside + extra }',
  [generated]: declaration,
  '/web/tests/setup.ts': 'declare const extra: number',
}
const unresolved = [Code.missingName, Code.missingName, Code.implicitAny]

const imported = '/opt/inside.ts'
const unrelated = '/opt/outside.ts'
const error = 'export const problem: string = true'
const limited = {
  '/tsconfig.json': '{"include":["src"]}',
  '/src/app.ts': 'import "../opt/inside"',
  [imported]: error,
  [unrelated]: error,
}

export const MEMBERSHIP_CASES: readonly ParityCase[] = [
  diagnostic('loose parent loads first', parent, [], (s) => publish(s, nested)),
  diagnostic('unopened strict child', web, [Code.implicitAny]),
  diagnostic('unopened checked JavaScript', script, [Code.missingProperty]),
  diagnostic('open strict child', web, [Code.implicitAny], (s) => open(s, web, source)),
  diagnostic('open-only strict child', draft, [Code.implicitAny], (s) => open(s, draft, source)),
  diagnostic('child config deletion exposes loose parent', draft, [], (s) => remove(s, child)),
  diagnostic('child on disk inherits loose parent', web, [], async (s) => {
    await close(s, draft)
    await close(s, web)
  }),
  diagnostic('inherited strict options and filtered globals', included, unresolved, (s) =>
    publish(s, inherited),
  ),
  diagnostic('opening an excluded global keeps it isolated', included, unresolved, (s) =>
    open(s, generated, declaration),
  ),
  diagnostic('base change and included declaration', included, [Code.missingName], (s) =>
    publish(s, { [base]: loose, [ambient]: declaration }, UPSERT_WORKSPACE_FILES),
  ),
  diagnostic(
    'deleted declaration stops supplying global',
    included,
    [Code.missingName, Code.missingName],
    (s) => remove(s, ambient),
  ),
  diagnostic('excluded import joins its caller', imported, [Code.mismatch], async (s) => {
    await close(s, generated)
    await publish(s, limited)
  }),
  diagnostic('unrelated excluded file stays out', unrelated, []),
]

const first = '/a/use.ts'
const second = '/b/use.ts'
const modulePath = '/shared/source.ts'
const caller = "import * as shared from '../shared/source'; export const result = shared.value"
const namespaceFiles = {
  '/a/tsconfig.json': '{}',
  '/b/tsconfig.json': '{}',
  [first]: caller,
  [second]: caller,
  [modulePath]: 'export const value = 1',
}
const origin = target(first, caller, 'value')
const exported = target(modulePath, namespaceFiles[modulePath], 'value')
const namespace = navigation('unopened namespace sibling', origin, exported, [
  origin,
  target(second, caller, 'value'),
  exported,
])

const theme = "import * as theme from '@theme'; export const color = theme.base"
const local = '/app/theme.ts'
const global = '/theme.ts'
const app = '/app/use.ts'
const other = '/other.ts'
const compilerOptions = { paths: { '@theme': ['./theme.ts'] } }
const themes = {
  '/tsconfig.json': JSON.stringify({ compilerOptions, include: ['*.ts', 'app/use.ts'] }),
  '/app/tsconfig.json': JSON.stringify({ compilerOptions }),
  [app]: theme,
  [other]: theme,
  [local]: 'export const base = 1',
  [global]: 'export const base = 2',
}

const disjointThemes = {
  ...themes,
  '/tsconfig.json': JSON.stringify({ compilerOptions, include: ['*.ts'] }),
}

function aliasCases(
  path: typeof app | typeof other,
  modulePath: typeof local | typeof global,
  conflictingSource?: string,
) {
  const caller = target(path, theme, 'base')
  const declaration = target(modulePath, themes[modulePath], 'base')
  const scope = conflictingSource ? 'overlapping' : 'disjoint'
  return navigation(
    `${scope} ${path} resolves @theme`,
    caller,
    declaration,
    [caller, declaration],
    { conflictingSource },
  )
}

export const DISCOVERY_CASES = [
  diagnostic('first namespace caller resolves', first, [], (s) => publish(s, namespaceFiles)),
].concat(
  namespace,
  diagnostic('nested alias resolves', app, [], (s) => publish(s, themes)),
  aliasCases(app, local, app),
  aliasCases(other, global, app),
  diagnostic('disjoint alias resolves', app, [], (s) => publish(s, disjointThemes)),
  aliasCases(app, local),
  aliasCases(other, global),
)
