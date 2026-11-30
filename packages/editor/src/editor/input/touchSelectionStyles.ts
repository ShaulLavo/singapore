const TOUCH_SELECTION_STYLES = `
.editor-touch-menu {
  --editor-touch-menu-default-background: #f8f8fa;
  --editor-touch-menu-default-foreground: #19191c;
  position: fixed;
  z-index: var(--editor-z-overlay-popup, 300);
  display: flex;
  align-items: center;
  max-width: calc(100vw - 16px);
  border-radius: 12px;
  color: var(--editor-touch-menu-foreground, var(--editor-touch-menu-default-foreground));
  background: var(--editor-touch-menu-background, var(--editor-touch-menu-default-background));
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.18);
  font:
    14px/1.2 system-ui,
    sans-serif;
  white-space: nowrap;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}

.editor-touch-menu::after {
  content: '';
  position: absolute;
  left: var(--editor-touch-arrow-x);
  width: 12px;
  height: 12px;
  background: inherit;
  transform: translateX(-50%) rotate(45deg);
}

.editor-touch-menu[data-side='top']::after {
  bottom: -5px;
}
.editor-touch-menu[data-side='bottom']::after {
  top: -5px;
}

.editor-touch-menu-actions {
  display: flex;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  border-radius: inherit;
}

.editor-touch-menu [data-action] {
  box-sizing: border-box;
  position: relative;
  z-index: 1;
  min-height: 44px;
  border: 0;
  border-radius: 10px;
  padding: 8px 12px;
  color: inherit;
  background: transparent;
  font: inherit;
  cursor: pointer;
}

.editor-touch-menu [data-action]:active,
.editor-touch-menu [data-action]:hover {
  background: var(--editor-touch-menu-action-background, rgb(128 128 128 / 0.15));
}
.editor-touch-menu [data-action][aria-disabled="true"] {
  opacity: 0.45;
}
.editor-touch-menu [data-action]:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -3px;
}
.editor-touch-menu [role='status'] {
  position: absolute;
  top: calc(100% + 12px);
  padding: 8px;
  background: inherit;
  color: inherit;
  border-radius: 8px;
  white-space: normal;
}

.editor-touch-menu:is([data-editor-theme-type='dark'], [data-editor-theme-type='high-contrast']) {
  --editor-touch-menu-default-background: #303033;
  --editor-touch-menu-default-foreground: #f5f5f7;
}

@media (prefers-color-scheme: dark) {
  .editor-touch-menu:not([data-editor-theme-type]) {
    --editor-touch-menu-default-background: #303033;
    --editor-touch-menu-default-foreground: #f5f5f7;
  }
}
`

const stylesByDocument = new WeakMap<Document, { style: HTMLStyleElement; users: number }>()

export function acquireTouchMenuStyles(document: Document): HTMLStyleElement {
  const existing = stylesByDocument.get(document)
  if (existing) {
    existing.users += 1
    return existing.style
  }

  const style = document.createElement('style')
  style.dataset.editorTouchMenu = ''
  style.textContent = TOUCH_SELECTION_STYLES
  stylesByDocument.set(document, { style, users: 1 })
  return style
}

export function releaseTouchMenuStyles(document: Document): void {
  const shared = stylesByDocument.get(document)
  if (!shared) return
  shared.users -= 1
  if (shared.users > 0) return
  shared.style.remove()
  stylesByDocument.delete(document)
}
