import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DARK_IMPORTED_TOKEN_HEXES,
  GITHUB_STYLE_DARK_THEME,
  GITHUB_STYLE_LIGHT_THEME,
  LIGHT_IMPORTED_TOKEN_HEXES,
  hasVisibleHighlightColor,
  normalizeColorToHex,
} from '../vscode-theme-fixture.mjs'

const compareDir = dirname(fileURLToPath(import.meta.url))
const runPath = resolve(compareDir, 'run.mjs')

test('run.mjs rejects unknown --theme values and non-singapore --theme vscode', () => {
  const unknown = spawnSync(process.execPath, [runPath, '--theme', 'monokai'], {
    cwd: compareDir,
    encoding: 'utf8',
  })
  assert.notEqual(unknown.status, 0)
  assert.match(unknown.stderr, /RangeError/)

  const multiEditor = spawnSync(
    process.execPath,
    [runPath, '--theme', 'vscode', '--editors', 'singapore,monaco'],
    {
      cwd: compareDir,
      encoding: 'utf8',
    },
  )
  assert.notEqual(multiEditor.status, 0)
  assert.match(multiEditor.stderr, /RangeError/)
})

test('imported highlight color verification distinguishes dark, light, and fallback styles', () => {
  assert.equal(normalizeColorToHex('rgb(255, 123, 114)'), '#ff7b72')
  assert.equal(normalizeColorToHex('#CF222EFF'), '#cf222e')
  assert.equal(normalizeColorToHex('var(--editor-token-keyword)'), null)

  const nodeInHost = {}
  const outsideNode = {}
  const host = { contains: (node) => node === nodeInHost }
  const doc = {
    styleSheets: [
      {
        cssRules: [
          {
            selectorText: '::highlight(editor-shared-token-1)',
            style: { color: 'rgb(255, 123, 114)' },
          },
          {
            selectorText: '::highlight(editor-shared-token-2)',
            style: { color: 'rgb(0, 128, 255)' },
          },
        ],
      },
    ],
    adoptedStyleSheets: [
      {
        cssRules: [
          {
            selectorText: '::highlight(editor-shared-token-3)',
            style: { color: '#cf222e' },
          },
        ],
      },
    ],
  }

  const darkRegistry = new Map([['editor-shared-token-1', [{ startContainer: nodeInHost }]]])
  assert.equal(hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES, doc, darkRegistry), true)
  assert.equal(hasVisibleHighlightColor(host, LIGHT_IMPORTED_TOKEN_HEXES, doc, darkRegistry), false)

  const fallbackRegistry = new Map([['editor-shared-token-2', [{ startContainer: nodeInHost }]]])
  assert.equal(
    hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES, doc, fallbackRegistry),
    false,
  )

  const outsideRegistry = new Map([['editor-shared-token-1', [{ startContainer: outsideNode }]]])
  assert.equal(
    hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES, doc, outsideRegistry),
    false,
  )

  const lightRegistry = new Map([['editor-shared-token-3', [{ startContainer: nodeInHost }]]])
  assert.equal(hasVisibleHighlightColor(host, LIGHT_IMPORTED_TOKEN_HEXES, doc, lightRegistry), true)
  assert.equal(hasVisibleHighlightColor(host, DARK_IMPORTED_TOKEN_HEXES, doc, lightRegistry), false)
  assert.notEqual(GITHUB_STYLE_DARK_THEME.name, GITHUB_STYLE_LIGHT_THEME.name)
})
