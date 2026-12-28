import { LspResponseError } from '@singapore-editor/lsp'
import { REQUEST_FAILED } from '../../../src/worker/protocol'
import { UPSERT_WORKSPACE_FILES } from '../../../src/worker/customMethods'
import { isRecord } from '../contract'
import { isRange, locationUris } from '../validators'
import {
  answer,
  change,
  close,
  Code,
  diagnostic,
  errorCodes,
  Method,
  open,
  publish,
  remove,
  uri,
} from './checks'
import { navigation, target } from './navigation'
import { positionIn, positionOf } from './project'

const local = '/palette/index.ts'
const dependency = '/node_modules/@studio/palette/index.ts'
const app = '/app/use.ts'
const preview = '/preview/use.ts'
const palette = 'export const base = 1'
const shadow = 'export const base = "dark"'
const importer =
  "import * as theme from '@studio/palette'; export const chosen: number = theme.base"
const relative = importer.replace('@studio/palette', '../palette/index')
const declaration = target(local, palette, 'base')
const caller = target(app, importer, 'base')
const uses = [declaration, caller, target(preview, relative, 'base')]

function packageCases(preserveSymlinks: boolean) {
  const key = `scoped package with preserveSymlinks=${preserveSymlinks}`
  const files = {
    '/palette/package.json': '{"name":"@studio/palette","types":"index.ts"}',
    '/palette/tsconfig.json': '{}',
    '/app/tsconfig.json': JSON.stringify({ compilerOptions: { preserveSymlinks } }),
    '/preview/tsconfig.json': '{}',
    [local]: palette,
    [app]: importer,
    [preview]: relative,
  }
  return [diagnostic(`${key} import`, app, [], (s) => publish(s, files))].concat(
    // With preserveSymlinks, TypeScript refuses a rename initiated inside a dependency.
    // Check that policy at the import and exercise the full edit from the local declaration.
    answer(
      `${key} rename eligibility at importer`,
      Method.prepareRename,
      [String(!preserveSymlinks)],
      async (s) => {
        const request = s.client.request(
          Method.prepareRename,
          positionIn(uri(caller.path), caller.position),
        )
        const result = await request.catch((error: unknown) => {
          if (
            preserveSymlinks &&
            error instanceof LspResponseError &&
            error.code === REQUEST_FAILED &&
            error.message.includes('node_modules')
          )
            return null
          throw error
        })
        if (result === null) return [String(false)]
        if (!isRange(result) && !(isRecord(result) && isRange(result.range)))
          throw new Error('Expected a rename range or a refusal')
        return [String(true)]
      },
    ),
    navigation(key, caller, declaration, uses, {
      renameFrom: preserveSymlinks ? declaration : caller,
      linkedDefinition: preserveSymlinks ? target(dependency, palette, 'base') : undefined,
    }),
    diagnostic(`${key} shadowed by dependency`, app, [Code.mismatch], (s) =>
      publish(s, { [dependency]: shadow }, UPSERT_WORKSPACE_FILES),
    ),
    diagnostic(`${key} relative import stays local`, preview, []),
    diagnostic(`${key} restored by deletion`, app, [], (s) => remove(s, dependency)),
    diagnostic(`${key} local edit reaches importer`, app, [Code.mismatch], (s) =>
      publish(s, { [local]: shadow }, UPSERT_WORKSPACE_FILES),
    ),
  )
}

const tsx = '/main.tsx'
const valid = 'export const view = <card name="ok" />'
const runtime = '/packages/ui/jsx-runtime.d.ts'
const intrinsic = 'namespace JSX { interface IntrinsicElements { card: { name: string } } }'
const ambient = '/jsx.d.ts'

function jsxCases(path: string, files: Readonly<Record<string, string>>) {
  return [
    diagnostic(`${path} types the JSX element`, tsx, [], async (s) => {
      await publish(s, files)
      await open(s, tsx, valid)
    }),
    answer(`${path} defines the JSX tag`, Method.definition, [uri(path)], async (s) =>
      locationUris(
        await s.client.request(Method.definition, positionIn(uri(tsx), positionOf(valid, 'card'))),
      ).map(uri),
    ),
    answer(
      `${path} checks the changed JSX attribute`,
      Method.diagnostic,
      [Code.mismatch],
      async (s) => {
        try {
          await change(s, tsx, valid.replace('"ok"', '{1}'))
          return await errorCodes(s, tsx)
        } finally {
          await close(s, tsx)
        }
      },
    ),
  ]
}

export const PACKAGE_CASES = packageCases(false).concat(
  packageCases(true),
  jsxCases(ambient, { [ambient]: `declare ${intrinsic}` }),
  jsxCases(runtime, {
    '/tsconfig.json': '{"compilerOptions":{"jsx":"react-jsx","jsxImportSource":"ui"}}',
    '/packages/ui/package.json': '{"name":"ui","exports":{"./jsx-runtime":"./jsx-runtime.d.ts"}}',
    [runtime]: `export ${intrinsic}`,
  }),
)
