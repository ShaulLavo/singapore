/** A TypeScript function carrying the three injections: JSDoc, a regex and a template string. */
export function injectionBlock(index: number): string {
  return [
    '/**',
    ` * Block ${index} doubles {@link value}.`,
    ' * @param {number} value the input',
    ' */',
    `export function block${index}(value: number): string {`,
    `  const pattern = /^[a-z]+${index}$/giu`,
    `  const label = \`item ${index}: \${value * 2}\``,
    '  return pattern.test(label) ? label : String(value / 2)',
    '}',
    '',
  ].join('\n')
}

/** `count` injection blocks, numbered from 0. */
export function injectionBlocks(count: number): string {
  return Array.from({ length: count }, (_, index) => injectionBlock(index)).join('')
}
