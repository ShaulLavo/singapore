import { describe, expect, it } from 'vitest'
import { bundledThemes } from 'shiki/themes'
import { SHIKI_THEMES, type ShikiThemePreset } from '../src/index'

describe('SHIKI_THEMES registry', () => {
  it('uses unique names that the bundled Shiki catalog can load', () => {
    const names = SHIKI_THEMES.map((theme) => theme.name)

    expect(new Set(names).size).toBe(names.length)
    for (const name of names) expect(bundledThemes).toHaveProperty(name)
  })

  it('gives every theme a label and a dark/light classification', () => {
    for (const theme of SHIKI_THEMES) {
      expect(theme.label.length).toBeGreaterThan(0)
      expect(['dark', 'light']).toContain(theme.type)
    }
  })

  it('classifies well-known themes correctly', () => {
    expect(themeByName('dark-plus').type).toBe('dark')
    expect(themeByName('light-plus').type).toBe('light')
    expect(themeByName('github-dark').type).toBe('dark')
    expect(themeByName('snazzy-light').type).toBe('light')
    expect(themeByName('min-light').type).toBe('light')
    expect(themeByName('houston').type).toBe('dark')
    expect(themeByName('vesper').type).toBe('dark')
  })
})

function themeByName(name: string): ShikiThemePreset {
  const theme = SHIKI_THEMES.find((candidate) => candidate.name === name)
  if (!theme) throw new Error(`Missing registry entry: ${name}`)
  return theme
}
