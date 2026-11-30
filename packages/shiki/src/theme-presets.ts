import type { VscodeTheme } from '@singapore-editor/core'
import type { BundledTheme } from 'shiki/themes'

export type ShikiThemePreset = {
  /** The name to use when registering or selecting the bundled Shiki theme. */
  readonly name: BundledTheme
  readonly label: string
  readonly type: NonNullable<VscodeTheme['type']>
}

export const SHIKI_THEMES: readonly ShikiThemePreset[] = [
  { name: 'andromeeda', label: 'Andromeeda', type: 'dark' },
  { name: 'aurora-x', label: 'Aurora X', type: 'dark' },
  { name: 'ayu-dark', label: 'Ayu Dark', type: 'dark' },
  { name: 'ayu-light', label: 'Ayu Light', type: 'light' },
  { name: 'ayu-mirage', label: 'Ayu Mirage', type: 'dark' },
  {
    name: 'catppuccin-frappe',
    label: 'Catppuccin Frappé',
    type: 'dark',
  },
  {
    name: 'catppuccin-latte',
    label: 'Catppuccin Latte',
    type: 'light',
  },
  {
    name: 'catppuccin-macchiato',
    label: 'Catppuccin Macchiato',
    type: 'dark',
  },
  {
    name: 'catppuccin-mocha',
    label: 'Catppuccin Mocha',
    type: 'dark',
  },
  { name: 'dark-plus', label: 'Dark Plus', type: 'dark' },
  { name: 'dracula', label: 'Dracula Theme', type: 'dark' },
  { name: 'dracula-soft', label: 'Dracula Theme Soft', type: 'dark' },
  { name: 'everforest-dark', label: 'Everforest Dark', type: 'dark' },
  {
    name: 'everforest-light',
    label: 'Everforest Light',
    type: 'light',
  },
  { name: 'github-dark', label: 'GitHub Dark', type: 'dark' },
  {
    name: 'github-dark-default',
    label: 'GitHub Dark Default',
    type: 'dark',
  },
  {
    name: 'github-dark-dimmed',
    label: 'GitHub Dark Dimmed',
    type: 'dark',
  },
  {
    name: 'github-dark-high-contrast',
    label: 'GitHub Dark High Contrast',
    type: 'dark',
  },
  { name: 'github-light', label: 'GitHub Light', type: 'light' },
  {
    name: 'github-light-default',
    label: 'GitHub Light Default',
    type: 'light',
  },
  {
    name: 'github-light-high-contrast',
    label: 'GitHub Light High Contrast',
    type: 'light',
  },
  {
    name: 'gruvbox-dark-hard',
    label: 'Gruvbox Dark Hard',
    type: 'dark',
  },
  {
    name: 'gruvbox-dark-medium',
    label: 'Gruvbox Dark Medium',
    type: 'dark',
  },
  {
    name: 'gruvbox-dark-soft',
    label: 'Gruvbox Dark Soft',
    type: 'dark',
  },
  {
    name: 'gruvbox-light-hard',
    label: 'Gruvbox Light Hard',
    type: 'light',
  },
  {
    name: 'gruvbox-light-medium',
    label: 'Gruvbox Light Medium',
    type: 'light',
  },
  {
    name: 'gruvbox-light-soft',
    label: 'Gruvbox Light Soft',
    type: 'light',
  },
  { name: 'horizon', label: 'Horizon', type: 'dark' },
  { name: 'horizon-bright', label: 'Horizon Bright', type: 'light' },
  { name: 'houston', label: 'Houston', type: 'dark' },
  { name: 'kanagawa-dragon', label: 'Kanagawa Dragon', type: 'dark' },
  { name: 'kanagawa-lotus', label: 'Kanagawa Lotus', type: 'light' },
  { name: 'kanagawa-wave', label: 'Kanagawa Wave', type: 'dark' },
  { name: 'laserwave', label: 'LaserWave', type: 'dark' },
  { name: 'light-plus', label: 'Light Plus', type: 'light' },
  { name: 'material-theme', label: 'Material Theme', type: 'dark' },
  {
    name: 'material-theme-darker',
    label: 'Material Theme Darker',
    type: 'dark',
  },
  {
    name: 'material-theme-lighter',
    label: 'Material Theme Lighter',
    type: 'light',
  },
  {
    name: 'material-theme-ocean',
    label: 'Material Theme Ocean',
    type: 'dark',
  },
  {
    name: 'material-theme-palenight',
    label: 'Material Theme Palenight',
    type: 'dark',
  },
  { name: 'min-dark', label: 'Min Dark', type: 'dark' },
  { name: 'min-light', label: 'Min Light', type: 'light' },
  { name: 'monokai', label: 'Monokai', type: 'dark' },
  { name: 'night-owl', label: 'Night Owl', type: 'dark' },
  { name: 'night-owl-light', label: 'Night Owl Light', type: 'light' },
  { name: 'nord', label: 'Nord', type: 'dark' },
  { name: 'one-dark-pro', label: 'One Dark Pro', type: 'dark' },
  { name: 'one-light', label: 'One Light', type: 'light' },
  { name: 'plastic', label: 'Plastic', type: 'dark' },
  { name: 'poimandres', label: 'Poimandres', type: 'dark' },
  { name: 'red', label: 'Red', type: 'dark' },
  { name: 'rose-pine', label: 'Rosé Pine', type: 'dark' },
  { name: 'rose-pine-dawn', label: 'Rosé Pine Dawn', type: 'light' },
  { name: 'rose-pine-moon', label: 'Rosé Pine Moon', type: 'dark' },
  { name: 'slack-dark', label: 'Slack Dark', type: 'dark' },
  { name: 'slack-ochin', label: 'Slack Ochin', type: 'light' },
  { name: 'snazzy-light', label: 'Snazzy Light', type: 'light' },
  { name: 'solarized-dark', label: 'Solarized Dark', type: 'dark' },
  { name: 'solarized-light', label: 'Solarized Light', type: 'light' },
  { name: 'synthwave-84', label: "Synthwave '84", type: 'dark' },
  { name: 'tokyo-night', label: 'Tokyo Night', type: 'dark' },
  { name: 'vesper', label: 'Vesper', type: 'dark' },
  { name: 'vitesse-black', label: 'Vitesse Black', type: 'dark' },
  { name: 'vitesse-dark', label: 'Vitesse Dark', type: 'dark' },
  { name: 'vitesse-light', label: 'Vitesse Light', type: 'light' },
]
