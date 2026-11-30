import { afterEach, expect, test } from 'vitest'

import {
  glyphAdvancesFor,
  PROPORTIONAL_WRAP_MARGIN_PX,
} from '../src/virtualization/projection/glyphAdvances'
import prose from '../../../docs/display/transforms.md?raw'
import source from '../src/editor/Editor.ts?raw'

const CJK = [
  '編集者は行を折り返すときに単語の境界を尊重します。',
  '这个编辑器在换行时会测量每个字符的实际宽度，以免文字溢出。',
  '한국어 문장도 같은 방식으로 줄바꿈되어야 합니다.',
  'Mixed 日本語 and English text wraps where it reaches the edge.',
]

const FONTS = ['Noto Sans', 'Liberation Sans', 'Noto Sans CJK JP']

const hosts: HTMLElement[] = []
afterEach(() => {
  for (const host of hosts.splice(0)) host.remove()
})

function lines(): readonly string[] {
  const all = CJK.concat(prose.split('\n'), source.split('\n'))
  return all
    .map((line) => line.replace(/\t/g, '    ').trimEnd())
    .filter((line) => line.length > 0)
    .slice(0, 2000)
}

test.each(FONTS)('shaped widths track layout in %s', async (font) => {
  const host = document.createElement('div')
  host.style.cssText = `position:absolute;left:0;top:0;white-space:pre;font:13px "${font}"`
  document.body.append(host)
  hosts.push(host)
  await document.fonts.load(`13px "${font}"`)
  const advances = glyphAdvancesFor(host)
  const measure = advances?.measure
  if (!advances || !measure) throw new Error('Expected native shaped advances')

  const spans = lines().map((line) => {
    const span = document.createElement('span')
    span.textContent = line
    host.append(span, document.createElement('br'))
    return span
  })
  const errors = spans.map(
    (span) => span.getBoundingClientRect().width - measure(span.textContent ?? ''),
  )

  const overflow = Math.max(...errors)
  const early = Math.min(...errors)
  expect(overflow, spans[errors.indexOf(overflow)]?.textContent ?? undefined).toBeLessThan(
    PROPORTIONAL_WRAP_MARGIN_PX,
  )
  expect(-early).toBeLessThan(16)
})
