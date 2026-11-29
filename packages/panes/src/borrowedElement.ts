export function borrowElement(
  element: HTMLElement,
  className: string,
  attributes: readonly string[],
  styles: readonly string[],
): () => void {
  const hadClass = element.classList.contains(className)
  const hadClassAttribute = element.hasAttribute('class')
  const hadStyleAttribute = element.hasAttribute('style')
  const originalAttributes = attributes.map((name) => ({ name, value: element.getAttribute(name) }))
  const originalStyles = styles.map((name) => ({
    name,
    value: element.style.getPropertyValue(name),
    priority: element.style.getPropertyPriority(name),
  }))

  return () => {
    for (const { name, value } of originalAttributes) {
      if (value === null) element.removeAttribute(name)
      else element.setAttribute(name, value)
    }
    for (const { name } of originalStyles) element.style.removeProperty(name)
    for (const { name, value, priority } of originalStyles) {
      if (value) element.style.setProperty(name, value, priority)
    }
    element.classList.toggle(className, hadClass)
    if (!hadClassAttribute && element.classList.length === 0) element.removeAttribute('class')
    if (!hadStyleAttribute && element.style.length === 0) element.removeAttribute('style')
  }
}

export function borrowPlacement(element: HTMLElement): () => void {
  const parent = element.parentNode
  const next = element.nextSibling
  return () => {
    if (!parent) return element.remove()
    parent.insertBefore(element, next?.parentNode === parent ? next : null)
  }
}
