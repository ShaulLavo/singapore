import { expect } from 'vitest'

/** The rows the view currently shows, in display order. */
export function visibleRowsInOrder(container: ParentNode): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-editor-virtual-row]')]
    .filter((row) => row.style.display !== 'none')
    .toSorted(
      (left, right) =>
        Number(left.dataset.editorVirtualRow) - Number(right.dataset.editorVirtualRow),
    )
}

/** Waits until the visible rows, read in display order, spell out exactly `text`. */
export async function expectRowsToSpell(container: ParentNode, text: string): Promise<void> {
  await expect
    .poll(() =>
      visibleRowsInOrder(container)
        .map((row) => row.textContent ?? '')
        .join(''),
    )
    .toBe(text)
}
