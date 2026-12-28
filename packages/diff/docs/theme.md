# diff colors

back to the [readme](../README.md)

Set `theme` on the host editor. Its `backgroundColor`, `foregroundColor` and `gutterBackgroundColor` apply to rows and gutters. In split mode the original pane follows the host unless it has its own theme. Call `editor.update({ theme })` to change both panes in place.

```ts
editor.update({
  theme: {
    type: 'light',
    backgroundColor: '#ffffff',
    foregroundColor: '#18181b',
    gutterBackgroundColor: '#f4f4f5',
    colors: { 'diff.added.bg': '#dcfce7' },
  },
})
```

The `@singapore-editor/diff/editor` entry registers these `EditorTheme.colors` IDs. Defaults follow the theme's `type`, and explicit colors override them. For a light theme, supply the base colors too.

- `diff.added`, `diff.deleted`: added and deleted gutter numbers and indicators
- `diff.modified`: input to the default hunk background mix
- `diff.added.bg`, `diff.deleted.bg`: changed rows and their gutter rows
- `diff.hunk.bg`, `diff.hunk.foreground`: hunk separators and their gutter rows
- `diff.placeholder.bg`: empty cells on one side of a split diff
- `diff.muted`: the empty diff message
- `diff.border`, `diff.split.handle`: host diff borders and split handles
