export function borrowElement(
  element: HTMLElement,
  className: string,
  attributes: readonly string[],
  styles: readonly string[],
): () => void {
  const hadClass = element.classList.contains(className)
  const hadClassAttribute = element.hasAttribute('class')
  const original = attributes.map((name) => ({ name, value: element.getAttribute(name) }))
  const restoreStyle = borrowInlineStyle(element, new Set(styles))

  return () => {
    for (const { name, value } of original) {
      if (value === null) element.removeAttribute(name)
      else element.setAttribute(name, value)
    }
    restoreStyle()
    element.classList.toggle(className, hadClass)
    if (!hadClassAttribute && element.classList.length === 0) element.removeAttribute('class')
  }
}

function borrowInlineStyle(element: HTMLElement, owned: ReadonlySet<string>): () => void {
  const original = element.getAttribute('style')
  const originalActive = element.style.cssText
  const probe = element.ownerDocument.implementation
    .createHTMLDocument()
    .createElement('span').style
  const initial = declarations(originalActive, probe).filter((entry) => isUnowned(entry, owned))

  return () => {
    const current = declarations(element.style.cssText, probe).filter((entry) =>
      isUnowned(entry, owned),
    )
    const previousByProperty = byProperty(initial)
    const currentByProperty = byProperty(current)
    restoreOriginalStyle(element, original, originalActive, probe)

    for (const name of previousByProperty.keys()) {
      if (!currentByProperty.has(name)) element.style.removeProperty(name)
    }
    for (const declaration of current) {
      if (declaration.properties.every((name) => previousByProperty.get(name) === declaration.css))
        continue
      applyDeclaration(element.style, declaration)
    }
  }
}

function restoreOriginalStyle(
  element: HTMLElement,
  original: string | null,
  originalActive: string,
  probe: CSSStyleDeclaration,
): void {
  if (original === null) return element.removeAttribute('style')
  probe.cssText = original
  const rawWasActive = probe.cssText === originalActive
  element.setAttribute('style', original)
  if (element.style.cssText === originalActive) return

  // A restrictive CSP can reject the attribute write while allowing CSSOM writes.
  for (const name of styleProperties(element.style)) element.style.removeProperty(name)
  const restore = rawWasActive ? original : originalActive
  const authored = declarations(restore, probe)
  // CSSOM writes overwrite existing priorities, so replay important declarations last.
  authored.sort((left, right) => Number(Boolean(left.priority)) - Number(Boolean(right.priority)))
  for (const declaration of authored) applyDeclaration(element.style, declaration)
  if (!rawWasActive) element.setAttribute('style', original)
}

function applyDeclaration(style: CSSStyleDeclaration, declaration: Declaration): void {
  const { name, value, priority } = declaration
  if (value) return style.setProperty(name, value, priority)
  // An empty value passed to setProperty removes the declaration.
  if (name.startsWith('--')) style.setProperty(name, ' ', priority)
}

type Declaration = {
  readonly css: string
  readonly properties: readonly string[]
  readonly name: string
  readonly value: string
  readonly priority: string
}

function isUnowned(declaration: Declaration, owned: ReadonlySet<string>): boolean {
  return (
    declaration.properties.length > 0 && declaration.properties.every((name) => !owned.has(name))
  )
}

function byProperty(items: readonly Declaration[]): Map<string, string> {
  return new Map(
    items.flatMap(({ css, properties }) => properties.map((name) => [name, css] as const)),
  )
}

function declarations(text: string, probe: CSSStyleDeclaration): Declaration[] {
  const parsed: Declaration[] = []
  for (const raw of splitDeclarations(text)) {
    probe.cssText = raw
    const css = probe.cssText
    const properties = styleProperties(probe)
    const colon = css.indexOf(':')
    if (colon < 0) continue
    const name = properties.length === 1 ? properties[0] : css.slice(0, colon).trim()
    if (!name) continue
    parsed.push({
      css,
      properties,
      name,
      value: probe.getPropertyValue(name),
      priority: probe.getPropertyPriority(name),
    })
  }
  return parsed
}

function styleProperties(style: CSSStyleDeclaration): string[] {
  return Array.from({ length: style.length }, (_, index) => style.item(index))
}

// Skip strings, escaped tokens and comments before counting bracketed blocks.
// A semicolon ends a declaration only outside those tokens and blocks.
const CSS_BOUNDARY_TOKENS =
  /\/\*[\s\S]*?\*\/|\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[()[\]{};]/gu

function splitDeclarations(text: string): string[] {
  const result: string[] = []
  let start = 0
  let depth = 0
  for (const { 0: token, index } of text.matchAll(CSS_BOUNDARY_TOKENS)) {
    if (token.length !== 1) continue
    if ('([{'.includes(token)) depth++
    if (')]}'.includes(token)) depth = Math.max(0, depth - 1)
    if (token !== ';' || depth !== 0) continue
    result.push(text.slice(start, index + 1))
    start = index + 1
  }
  if (start < text.length) result.push(text.slice(start))
  return result
}

export function borrowPlacement(element: HTMLElement): () => void {
  const parent = element.parentNode
  const next = element.nextSibling
  return () => {
    if (!parent) return element.remove()
    parent.insertBefore(element, next?.parentNode === parent ? next : null)
  }
}
