import { EDITOR_OPTION_DESCRIPTORS, type EditorControlledOptionName } from '@singapore-editor/dom'

export function descriptorFor(
  name: EditorControlledOptionName,
): (typeof EDITOR_OPTION_DESCRIPTORS)[number] {
  const descriptor = EDITOR_OPTION_DESCRIPTORS.find((entry) => entry.name === name)
  if (!descriptor) throw new Error(`Missing descriptor for ${name}`)

  return descriptor
}
