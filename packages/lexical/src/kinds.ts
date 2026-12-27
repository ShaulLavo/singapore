import {
  editorColorValue,
  type EditorTokenStyle,
  type EditorSyntaxThemeColor,
} from '@singapore-editor/core'

// Use the same registered color ids as core's capture rules. Referencing the
// scope resolver here would pull the full capture table into small embeds.
export const styles: EditorTokenStyle[] = []

function color(key: EditorSyntaxThemeColor): number {
  const style: EditorTokenStyle = { color: editorColorValue('syntax.' + key) }
  return styles.push(key === 'comment' ? { ...style, fontStyle: 'italic' } : style) - 1
}

// Singapore assigns the same palette color to imported names and parameter declarations.
export const imported = color('keywordImport')

export const plain = -1
export const punctuation = color('bracket')
export const variable = color('variable')
export const property = color('property')
export const callable = color('function')
export const keyword = color('keyword')
export const declaration = color('keywordDeclaration')
export const parameter = imported
export const type = color('type')
export const definition = color('typeDefinition')
export const typeParameter = color('typeParameter')
export const builtin = color('variableBuiltin')
export const constant = color('constant')
export const number = color('number')
export const string = color('string')
export const comment = color('comment')
export const attribute = color('attribute')
export const namespace = color('namespace')
