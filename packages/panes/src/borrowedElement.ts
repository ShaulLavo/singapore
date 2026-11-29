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
      applyDeclaration(element.style, declaration, probe)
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
  for (const declaration of declarations(restore, probe))
    applyDeclaration(element.style, declaration, probe)
  if (!rawWasActive) element.setAttribute('style', original)
}

function applyDeclaration(
  style: CSSStyleDeclaration,
  declaration: Declaration,
  probe: CSSStyleDeclaration,
): void {
  const colon = declaration.css.indexOf(':')
  if (colon < 0) return
  probe.cssText = declaration.css
  const name =
    declaration.properties.length === 1
      ? declaration.properties[0]
      : declaration.css.slice(0, colon).trim()
  if (!name) return
  const value = probe.getPropertyValue(name)
  if (value) style.setProperty(name, value, probe.getPropertyPriority(name))
}

type Declaration = {
  readonly css: string
  readonly properties: readonly string[]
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
  return splitDeclarations(text).map((raw) => {
    probe.cssText = raw
    return { css: probe.cssText, properties: styleProperties(probe) }
  })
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
