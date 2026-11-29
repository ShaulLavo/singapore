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
  const probe = element.ownerDocument.createElement('span').style
  const initial = declarations(element.style.cssText, probe).filter((entry) =>
    isUnowned(entry, owned),
  )

  return () => {
    const current = declarations(element.style.cssText, probe).filter((entry) =>
      isUnowned(entry, owned),
    )
    const previousByProperty = byProperty(initial)
    const currentByProperty = byProperty(current)
    const keys = new Set(
      Array.from(previousByProperty.keys()).concat(Array.from(currentByProperty.keys())),
    )
    const changed = new Set(
      Array.from(keys).filter(
        (name) => previousByProperty.get(name) !== currentByProperty.get(name),
      ),
    )
    if (changed.size === 0) {
      if (original === null) element.removeAttribute('style')
      else element.setAttribute('style', original)
      return
    }

    const restored = declarations(original ?? '', probe)
      .filter(({ properties }) => !properties.some((name) => changed.has(name)))
      .map(({ raw }) => raw)
      .concat(
        current
          .filter(({ properties }) => properties.some((name) => changed.has(name)))
          .map(({ raw }) => raw),
      )
      .join(';')
    if (restored) element.setAttribute('style', restored)
    else element.removeAttribute('style')
  }
}

type Declaration = {
  readonly raw: string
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
    return {
      raw,
      css: probe.cssText,
      properties: Array.from({ length: probe.length }, (_, index) => probe.item(index)),
    }
  })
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
