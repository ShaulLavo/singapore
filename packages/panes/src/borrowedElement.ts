export function borrowElement(
  element: HTMLElement,
  className: string,
  attributes: readonly string[],
  styles: readonly string[],
): () => void {
  const hadClass = element.classList.contains(className)
  const hadClassAttribute = element.hasAttribute('class')
  const originalAttributes = attributes.map((name) => ({ name, value: element.getAttribute(name) }))
  const restoreStyle = borrowInlineStyle(element, styles)

  return () => {
    for (const { name, value } of originalAttributes) {
      if (value === null) element.removeAttribute(name)
      else element.setAttribute(name, value)
    }
    restoreStyle()
    element.classList.toggle(className, hadClass)
    if (!hadClassAttribute && element.classList.length === 0) element.removeAttribute('class')
  }
}

function borrowInlineStyle(element: HTMLElement, properties: readonly string[]): () => void {
  const original = element.getAttribute('style')
  const owned = new Set(properties)
  const initial = unownedStyles(element.style, owned)

  return () => {
    const current = unownedStyles(element.style, owned)
    if (original === null) element.removeAttribute('style')
    else element.setAttribute('style', original)

    const changes = element.ownerDocument.createElement('span').style
    for (const [name, value] of initial) {
      if (!current.has(name) || current.get(name)?.priority !== value.priority) {
        element.style.removeProperty(name)
      }
    }
    for (const [name, value] of current) {
      const before = initial.get(name)
      if (before?.value === value.value && before.priority === value.priority) continue
      changes.setProperty(name, value.value, value.priority)
    }
    if (changes.length === 0) return
    const restored = element.getAttribute('style')
    element.setAttribute('style', restored ? `${restored}; ${changes.cssText}` : changes.cssText)
  }
}

type InlineStyle = { readonly value: string; readonly priority: string }

function unownedStyles(
  style: CSSStyleDeclaration,
  owned: ReadonlySet<string>,
): Map<string, InlineStyle> {
  const styles = new Map<string, InlineStyle>()
  for (let index = 0; index < style.length; index++) {
    const name = style.item(index)
    if (owned.has(name)) continue
    const value = style.getPropertyValue(name)
    const priority = style.getPropertyPriority(name)
    styles.set(name, { value, priority })
  }
  return styles
}

export function borrowPlacement(element: HTMLElement): () => void {
  const parent = element.parentNode
  const next = element.nextSibling
  return () => {
    if (!parent) return element.remove()
    parent.insertBefore(element, next?.parentNode === parent ? next : null)
  }
}
