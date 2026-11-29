export function borrowElement(
  element: HTMLElement,
  className: string,
  attributes: readonly string[],
): () => void {
  const hadClass = element.classList.contains(className)
  const hadClassAttribute = element.hasAttribute('class')
  const original = attributes.map((name) => ({ name, value: element.getAttribute(name) }))

  return () => {
    for (const { name, value } of original) {
      if (value === null) element.removeAttribute(name)
      else element.setAttribute(name, value)
    }
    element.classList.toggle(className, hadClass)
    if (!hadClassAttribute && element.classList.length === 0) element.removeAttribute('class')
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
