import { resolveLanguages } from './language'
import {
  javascript,
  typescript,
  tsx,
  rust,
  python,
  c,
  cpp,
  go,
  zig,
  java,
  csharp,
  css,
  json,
  jsonc,
} from './languages'

export const languageFor = resolveLanguages([
  typescript,
  javascript,
  tsx,
  rust,
  python,
  c,
  cpp,
  go,
  zig,
  java,
  csharp,
  css,
  json,
  jsonc,
])
