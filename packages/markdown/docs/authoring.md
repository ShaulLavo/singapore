# Authoring commands

Set `authoring: true` in `createMarkdownPlugin()` to use these commands in Source, Reveal or Visual.
The `markdownEditor()` preset enables them by default. Preview always disables authoring.
Source starts the parser when the first command needs structural records.

| command                  | does                                                                 |
| ------------------------ | -------------------------------------------------------------------- |
| `markdown.bold`          | toggles `**`                                                         |
| `markdown.italic`        | toggles `*`                                                          |
| `markdown.strikethrough` | toggles `~~`                                                         |
| `markdown.code`          | toggles backticks                                                    |
| `markdown.link`          | wraps in a link, or selects the destination of the link at the caret |
| `markdown.heading`       | level-two heading                                                    |
| `markdown.bulletList`    | bullet list                                                          |
| `markdown.orderedList`   | numbered list                                                        |
| `markdown.taskList`      | task list                                                            |
| `markdown.toggleTask`    | checks or unchecks a task, bulleted or numbered                      |
| `markdown.quote`         | block quote                                                          |
| `markdown.codeBlock`     | fenced code block                                                    |

The preset includes `markdownPack` for keyboard shortcuts. With the standalone plugin, add that pack to the editor's keymap. Mod+B, Mod+I and Mod+Shift+K apply bold, italic and link. Outside code blocks, Tab and Shift+Tab indent and outdent list items.

## how they edit

commands run on one selection in a writable markdown document. each one edits the source directly, so the buffer's undo history keeps every change

they read the parser's current records, so a command can remove the mark around the caret or select an existing link destination. a command that runs before the parse is current waits for it. a pending command is dropped if its document, source, selection or writability changes in the meantime

toggling a nonempty selection removes marks that intersect it and leaves formatting outside it alone. an unmarked selection gets marks on each nonblank line. italics use asterisks, so a partial-word selection stays valid markdown

## Reveal and Visual

Pipe tables reserve space for hidden markup so cells stay in their columns. Rendered links carry their destination as `href` and as a tooltip.
