import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { VscodeTheme } from '@singapore-editor/core'

const themeRevisionCache = new WeakMap<VscodeTheme, string>()
const textEncoder = new TextEncoder()

/**
 * Computes a collision-safe synchronous 128-bit content digest over the canonical JSON
 * representation of a VS Code theme, memoized by object identity.
 */
export function computeVscodeThemeRevision(theme: VscodeTheme): string {
  const cached = themeRevisionCache.get(theme)
  if (cached !== undefined) return cached
  const digest = sha256Hex128(canonicalJson(theme))
  themeRevisionCache.set(theme, digest)
  return digest
}

/** Computes a collision-safe synchronous 128-bit content digest over arbitrary canonical JSON. */
export function computeCanonicalContentDigest(value: unknown): string {
  return sha256Hex128(canonicalJson(value))
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? 'null' : canonicalJson(item)))
    return `[${items.join(',')}]`
  }
  const entries: string[] = []
  const keys = Object.keys(value)
  keys.sort()
  for (const key of keys) {
    const entryValue = (value as Record<string, unknown>)[key]
    if (entryValue === undefined) continue
    entries.push(`${JSON.stringify(key)}:${canonicalJson(entryValue)}`)
  }
  return `{${entries.join(',')}}`
}

function sha256Hex128(text: string): string {
  return bytesToHex(sha256(textEncoder.encode(text)).subarray(0, 16))
}
