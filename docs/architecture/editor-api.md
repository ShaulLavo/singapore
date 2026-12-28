# One editor with options and plugins

**Design and implementation notes, 28 December 2026.** The [browser guide](../base-editor.md)
and [package examples](../../packages/singapore/README.md) describe this checkout.
The public npm release predates these changes. The review below records the original problems,
the current API and the remaining proposals.

Start with plain text. Adding a minimap later preserves the editor import,
text, undo history and event handlers.

```ts
import { Editor } from '@singapore-editor/singapore'

const editor = new Editor(host)
editor.setText('hello')
```

The editor also accepts typing immediately when the caller omits `setText`. The browser
entry loads its own CSS. Give the host a height unless the editor grows with its content.
Use `editor.focus()` to move keyboard focus into the editor. Call `editor.dispose()`
when the host goes away.

The application configures that same editor in two ways. **Options** adjust built-in
behavior. **Plugins** supply optional behavior. Word wrapping works with an empty
plugin list. Line numbers and syntax highlighting each require a plugin.

```ts
import { Editor, lineNumbers } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'

const editor = new Editor(host, {
  wordWrap: true,
  plugins: [lineNumbers(), typescript()],
})
editor.setText('const answer = 42')
editor.update({ plugins: [] })
```

The final call removes the gutter and the syntax provider. Wrapping, text, selection
and undo history stay in place. A preset is a copyable function returning the same
options object. It has no special status at runtime.

**Implemented in this checkout.** The [root browser tests](../../packages/singapore/test/editorOptions.browser.test.ts)
exercise the example above, partial updates, grouped plugins, independent handles,
grammar selection, accessible labels and history. The [authoring tests](../../packages/singapore/test/pluginAuthoring.browser.test.ts)
cover `definePlugin`, live plugin options, conflicts and inspecting settings.
The [preset tests](../../packages/singapore/test/presets.browser.test.ts) exercise code,
Markdown, composer and diff as plain options. The public kit and feature types have been removed.
The [text tests](../../packages/singapore/test/textOperations.browser.test.ts) cover
selection edits, shared history and read-only writes. The [setup tests](../../packages/singapore/test/setupFeedback.browser.test.ts)
cover grammar selection, host sizing, recovery and warning deduplication.
React and Solid now use one [command implementation](../../packages/editor/src/editor/configuration/bindingCommands.ts).
The [change event tests](../../packages/singapore/test/changeEvents.browser.test.ts)
separate local text notifications from selection, loads and peer updates.
The [folding tests](../../packages/singapore/test/folding.browser.test.ts) cover
late installation, shared owners and restoration of collapsed regions. The
[scope tests](../../packages/scope-lines/test/stickyScroll.test.ts) check that
sticky headers and guides can share indentation ranges without enabling commands.
Both package roots expose one [constructor and plugin type](../../packages/singapore/test/root.browser.test.ts).
The [Markdown input tests](../../packages/singapore/test/markdownInput.browser.test.ts)
exercise wrapping, IME input, directional selection, copy, resizing and row recycling.

The same [Find import](../../packages/find/README.md#api-highlights) installs the
plugin with `find()` and retrieves its controls with `editor.get(find)`. Custom
plugins can provide typed controls, [register commands](#writing-a-plugin) with
default shortcuts and insert text through the scope. A failed setup or live
option watcher [reports the plugin and phase](#what-survives-a-failed-update).
Read-only projections can protect the source before setup begins.

**Still proposed.** Additional commands and their default bindings still ship with
the root. A separate `shortcuts()` group remains an open design choice. Dependency
failure handling, richer inspection and further reductions to the editor's method list
also remain open.

- [Published package review](#fresh-install-review) and [runtime feedback](#runtime-feedback)
- [Using, extending and copying presets](#presets-are-recipes)
- [Settings, conflicts and live updates](#the-application-owns-settings)
- [Text, history and change events](#text-and-history-have-explicit-operations)
- [Common integrations](#common-integrations)
- [Writing a plugin](#writing-a-plugin)
- [Runtime and package boundaries](#one-editor-implementation)
- [Migration](#migration), [acceptance tests](#acceptance-tests) and [open decisions](#decisions-still-open-for-review)

## Why the current API needs to change

[PR #328](https://github.com/ShaulLavo/singapore/pull/328) introduced the split on
27 December 2026 in [commit `12fdc4c91`](https://github.com/ShaulLavo/singapore/commit/12fdc4c9191536cc7d142ac12f81a2d36fe91364).
It added a second `Editor` class and plugin host under `/base`. The root kept the
original editor. The same names exposed different behavior until this refactor.

The first-use review exercised local builds in Chromium before this refactor. The following programs compiled
and still surprised the caller.

| What the caller did                                                                    | What happened                                                         | Required outcome                                                                        |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Passed the same variable containing `defaultText` and `readOnly: true` to both editors | The base refused typing. The full editor accepted it.                 | One constructor and one read-only contract, including options passed through variables. |
| Focused an empty composer, typed a message and pressed Enter                           | Submission returned an empty string. Initializing with `''` fixed it. | The first keystroke works with no initialization call.                                  |
| Asked for `languageId: 'typescript'` in a code kit                                     | Find worked, but syntax stayed `plain`.                               | One obvious import enables TypeScript. Missing providers are diagnosable.               |
| Called `reconfigure({ wordWrap: true })`                                               | Find disappeared because the call replaced the kit.                   | Updating one setting keeps every omitted setting and plugin.                            |
| Recorded `onChange` before wiring autosave                                             | Moving the caret fired the full editor's callback.                    | Text, state and individual transactions have distinct listeners.                        |
| Replaced shared text through `setText`                                                 | The edited view left the shared buffer.                               | Names and hover docs distinguish opening text, editing it and synchronizing it.         |

### Fresh install review

A second reviewer installed the published packages in a fresh Vite project and ran
six setups in headless Chromium. They rated the experience **7/10**. Plain text with
`defaultText`, Markdown and controlled React worked on the first try. Split diff
worked after the reviewer found the nested snapshot source. A dark TypeScript editor
with colors, diagnostics and a minimap took about ten lines once the imports and
options were right. The first attempt failed to compile.

| Aspect             | Score | What affected it                                                                                     |
| ------------------ | ----- | ---------------------------------------------------------------------------------------------------- |
| First five minutes | 7/10  | One constructor and a preset got most setups running.                                                |
| Appearance         | 8/10  | The resulting setup code was short and readable.                                                     |
| Naming             | 5/10  | The reviewer guessed `getText()`, `undo()`, `readOnly` and `setLanguage()`.                          |
| Consistency        | 5/10  | In the reviewed checkout, two entries exported `Editor` and `EditorPlugin` with different contracts. |
| Types              | 9/10  | The compiler caught the reviewer's incorrect names and option types.                                 |
| Runtime feedback   | 4/10  | Several valid calls failed silently.                                                                 |
| Capability         | 9/10  | Rich integrations took little configuration once wired correctly.                                    |
| AI use             | 7/10  | Types helped correct guesses. Silent failures still required browser checks.                         |

Both reviews found the same input failure. The full editor reported editable and
the composer displayed its placeholder, but neither retained typing until given
`defaultText: ''` or `setText('')`. The [landing page snippet](../../site/src/landing/samples.ts) omits that step.
The [composer tests](../../packages/singapore/test/composer.browser.test.ts) now omit
that step too. The [first input suite](../../packages/singapore/test/firstInput.browser.test.ts)
exercises typing, paste, undo, composition and document replacement across browsers.

The reviewed code kit accepted `lineNumbers: true`. Its `lsp` and `minimap` fields
expected features, so `createTypeScriptLspPlugin()` and `createMinimapPlugin()`
failed there. Its `languages` field expected grammar contributions, so `typeScript()`
failed there too. The [code preset](../../packages/singapore/src/code.ts) now returns
ordinary options. All three plugins go in `plugins`.

The reviewer prioritized empty input, plugin wiring, everyday names, consistent
contracts, [runtime feedback](#runtime-feedback) and the
[release mismatch](#published-examples-must-match-the-install), in that order.
They also flagged [crowded autocomplete](#what-belongs-on-editor) and an
[unconfirmed loading delay](#investigate-concurrent-loading).

## Presets are recipes

### Use a preset directly

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'

const editor = new Editor(host, codeEditor())
```

A preset returns a fresh object. Declare the keys it actually supplies, including a
required list. Widen values such as `wordWrap: false` to `boolean` so callers can
reassign a customized recipe. `satisfies EditorOptions` alone can preserve literal
`false`. Returning all of `EditorOptions` makes the list optional and exposes
mount-only fields to `update` and JSX.

### Add a plugin

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'
import { typescriptLsp } from '@singapore-editor/typescript-lsp'
import { minimap } from '@singapore-editor/minimap'

const code = codeEditor()
const editor = new Editor(host, {
  ...code,
  theme: { type: 'dark' },
  wordWrap: true,
  defaultText: 'const answer: number = "42"',
  plugins: [code.plugins, typescript(), minimap(), typescriptLsp({ uri: 'file:///src/main.ts' })],
})
```

Spreading `code` copies its settings. Assigning `plugins` replaces that property, just
like any JavaScript array property. Group the old list and the additions in a new
list. `[code.plugins, showMap && minimap()]` accepts `false` even when the
original list holds only plugins.

The string assigned to a number is deliberate. The grammar supplies colors.
The [TypeScript language service](../../packages/typescript-lsp/src/types.ts)
should flag the assignment. Change `"42"` to `42` and the diagnostic should clear.
The URI is a plain plugin option. No named document or shared session is required.
For colors and a minimap alone, omit the language service import and use
`[code.plugins, typescript(), minimap()]`.

The [packed browser fixtures](../../scripts/fixtures/umbrella/browser.mjs) check that
the TypeScript setup works in React and Solid. Both tests exercise Find, syntax
colors, the overview and error 2322. Correcting the assignment and turning off
the overview keeps the language service connected.

The catalog bundles its WebAssembly and query files. Upstream grammars are build
dependencies. Installing the native Svelte binding used to fail on Node 26 even
in a TypeScript-only project. The packed tests also load Svelte from the catalog
and verify that the application did not install the native package.

### Compose two presets

```ts
import { Editor } from '@singapore-editor/singapore'
import { markdownEditor } from '@singapore-editor/singapore/markdown'
import { find } from '@singapore-editor/find'

const notes = markdownEditor({ mode: 'reveal' })
const reading = { fontSize: 16, lineHeight: 24, plugins: [find()] }

const editor = new Editor(host, {
  ...notes,
  ...reading,
  fontSize: 18,
  plugins: [notes.plugins, reading.plugins],
})
```

The application can take just `notes.plugins`, or split the two parts with
`const { plugins, ...options } = notes`. This gives callers separate settings and
behavior without a required `.options` wrapper. Use only compatible behaviors together.
Two presets that both want to own the whole scroll area need separate views.

### Copy the recipe to subtract or replace behavior

Here is the [code preset](../../packages/singapore/src/code.ts) using public imports.
The same function works in a consumer project under any name.

```ts
import {
  basicSetup,
  bracketMatching,
  documentLinks,
  occurrenceHighlight,
  type EditorPlugin,
} from '@singapore-editor/singapore'
import { find } from '@singapore-editor/find'

export function codeEditor(): { wordWrap: boolean; plugins: readonly EditorPlugin[] } {
  return {
    wordWrap: false,
    plugins: basicSetup.concat(find(), bracketMatching(), occurrenceHighlight(), documentLinks()),
  }
}
```

`basicSetup` is a reusable list of `lineNumbers()`, `folding()` and `multiCursor()`.
The [multi-cursor tests](../../packages/singapore/test/multiCursor.browser.test.ts)
exercise the bare editor, individual owners, removal and switching to the code
preset. The proposed `shortcuts()` group would own additional key bindings.
To omit line numbers, copy the recipe and use the other plugins.

```ts
import {
  Editor,
  bracketMatching,
  documentLinks,
  folding,
  multiCursor,
  occurrenceHighlight,
} from '@singapore-editor/singapore'
import { find } from '@singapore-editor/find'

const editor = new Editor(host, {
  plugins: [
    folding(),
    multiCursor(),
    find(),
    bracketMatching(),
    occurrenceHighlight(),
    documentLinks(),
  ],
})
```

For one customization, `[code.plugins, lineNumbers({ minWidth: 40 })]`
[configures the existing gutter](#multiple-owners-of-one-plugin). Copying pins
the choice of plugins. The imported implementations still receive package updates.

Ship the source, imports and install command beside each preset. **Copy preset source**
includes the direct dependencies as a comment. The example above needs both
`@singapore-editor/singapore` and `@singapore-editor/find`. Generate the displayed
source from the implementation and compile it in a clean pnpm project with isolated
dependencies. A private import or reliance on a hoisted transitive dependency fails this test.

### What Singapore resolves

| Input                                                      | Meaning                                                                                                                            |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `new Editor(host, options?)`                               | One plain object. No array overload, variadic merge or preset detection.                                                           |
| `options.plugins`                                          | A readonly array of plugin values, nested arrays, `false`, `null` or `undefined`. Skip the last three so conditional entries work. |
| `lineNumbers()`, `find()`, `minimap()`                     | Each call returns an inert plugin value. A plugin group can return an array.                                                       |
| `codeEditor()`, `markdownEditor()`, `composer()`, `diff()` | Each returns options for the constructor. Place only its `.plugins` inside another plugin list.                                    |

Keep settings out of plugin lists. Reject `plugins: [{ fontSize: 14 }]` and
`plugins: [codeEditor()]` in TypeScript. Give JavaScript callers a diagnostic with
the array path and a suggested fix. A preset needs no runtime type, `definePreset`,
`combine`, exclusion flags or custom merge rules.

This excerpt summarizes the [public types](../../packages/editor/src/editor/types.ts).
`PluginInput` describes what callers can put in a list or pass to `add`.
Use `attachSession` to connect a shared document.

```ts
import type { EditorPlugin } from '@singapore-editor/singapore'

type PluginInput = EditorPlugin | readonly PluginInput[] | false | null | undefined

type Settings = {
  readonly fontSize?: number | undefined
  readonly readOnly?: boolean | undefined
  readonly ariaLabel?: string | undefined
  readonly wordWrap?: boolean | undefined
  readonly maxHeight?: number | undefined
  readonly plugins?: readonly PluginInput[] | undefined
}

type EditorOptions = Settings & { defaultText?: string }

type EditorPatch = Settings & { defaultText?: never; session?: never }

interface PluginRegistration {
  replace(next: PluginInput): void
  dispose(): void
}
```

Use `update(patch: EditorPatch)` and `add(input: PluginInput): PluginRegistration`.
Live settings accept explicit `undefined` with `exactOptionalPropertyTypes`.
At construction it selects the default. In an update it requests a reset.
The `never` fields also catch attempts to resubmit initial text through a variable.

## The application owns settings

If `fontSize` is 16, adding, removing or reordering plugins cannot make it 14.
The editor receives the final object after JavaScript spread. An explicit property
after the spreads wins. This is a shallow operation, including for themes and callbacks.
No configuration plugin, hidden defaults, priority numbers or conflict exceptions
participate in setting an editor preference.

For example, spreading `{ fontSize: 16 }` and then `{ fontSize: 14 }` in the same
object gives Singapore 14. Put `fontSize: 16` after both spreads to pin the choice.
The order of those explicit assignments matters. The order of syntax, minimap or
Markdown plugins does not. This is why the constructor accepts options and a
behavior list instead of treating both as interchangeable entries.

The plugin scope has no global option setters. A minimap owns its side and scale.
The Markdown preset puts wrapping and prose input in the returned options. Markdown
Preview holds the view read-only while the application requests the preview. A hold is a
constraint on editing, independent of the user's preference. Releasing the last hold
restores the **latest** preference. A sibling view can still edit the buffer.

Split diff likewise [suspends wrapping](../../packages/diff/src/splitLayout.ts)
for as long as the panes need aligned rows. Keep the preferred value separate from the
effective value. Any active read-only hold blocks edits. Any wrap suspension disables
wrapping. Releasing a hold never restores an old snapshot of the options.

An explicit host preference wins when attaching a session. Otherwise, the view may
restore its saved wrap choice. `toggleWordWrap` changes the current preference, even
while wrapping is suspended. Compare the next explicit patch to that live preference.
After `false`, a user toggle and another explicit `false`, wrapping must be off.
Unrelated framework renders send no patch for unchanged props.

For debugging, `editor.inspect('fontSize')` reports the requested and effective
values and whether the constructor, an update or the stylesheet supplied the size.
For `readOnly` and `wordWrap` it counts active holds. `editor.inspect()` lists installed
plugins and diagnostics, including the owners involved in conflicts. JavaScript discards the history of object spreads,
so the inspector cannot recover the name of a preset that supplied an overwritten value.
Keep inspection on demand and out of the typing path.

### Who handles a keystroke

The editor loads the [default bindings](../../packages/editor/src/keymap/presets.ts).
A plugin can add its own shortcut with `scope.command`. An explicit host binding
has priority in the same context. A host that supplies its own dispatcher owns
the keymap. Singapore registers the commands and leaves that keymap alone.

The [shortcut resolver](../../packages/editor/src/keymap/pluginShortcuts.ts) compares
strokes after resolving the platform modifier. On Linux, `Mod+J` and `Ctrl+J`
describe the same keys. If two plugins bind them to different actions, neither
default wins. `SHORTCUT_CONFLICT` lists both IDs. Both commands remain callable.
Remove an owner to restore the surviving default, or choose one explicitly.

```ts
editor.update({ keymap: { bindings: [{ keys: 'Mod+J', command: 'notes.jump' }] } })
```

The [hosted dispatcher tests](../../packages/editor/test/hostedHotkeys.test.ts)
cover both installation orders, host overrides, fallback on `false`, explicit
disposal and read-only commands. The [browser tests](../../packages/editor/test/chords.browser.test.ts)
exercise a real two-stroke chord.

#### Proposed split of the default keymap

The bare editor owns one dispatcher with the platform undo and redo bindings. Never
dispatch the same history operation again through `beforeinput`. Respect composition
and the existing [hosted input contract](extension-hooks.md#input-event-order-and-the-contract).
A plugin's own command shortcut works without `shortcuts()`. That optional group
adds the other editing bindings. `shortcuts(myBindings)` contributes individual
bindings alongside them.

For each event, the proposed dispatch order is as follows.

1. Explicit host bindings, in the host's listed order.
2. The focused widget, starting at the innermost active scope.
3. Plugin bindings for the current context, including imperative registrations.
4. Bare history bindings, then the browser's normal action.

Stop after the first handler accepts. A handler returning `false` declines the event.
Within the same plugin context, coalesce identical bindings. If distinct commands
still compete, report their IDs and skip the ambiguous bindings. The host can choose
one explicitly. Installation order never resolves a tie. In the composer an active
mention popup gets Enter before submit. Once accepted, the same Enter cannot also
send the draft. IME confirmation never submits.

### Runtime feedback

The fresh install produced no warning in three recoverable cases. The checkout now
reports these through `onDiagnostic` and exposes active issues in `editor.inspect()`.
Each report includes a stable code, the relevant operation or setting and a concrete
fix. Keep source text out of reports. In development, send unhandled reports to
the console once per editor while the condition persists. Clear them on recovery.

| Condition                                                                          | What the caller sees                                                                                        | When to stay quiet                                                              |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A requested language has no matching provider after registration settles           | `MISSING_LANGUAGE_PROVIDER` names the ID and suggests installing its plugin. Text stays editable.           | Plain text by choice, a loading provider or a working alternative highlighter.  |
| A connected container in a visible panel still has zero usable height after layout | `ZERO_HOST_HEIGHT` suggests setting a CSS height or using `height: 'content'`. Recheck on resize.           | Detached nodes, hidden tabs awaiting reveal and content-height editors.         |
| Application code calls `edit`, `insertText` or `replaceText` on a read-only view   | Return `false`. `READ_ONLY_EDIT` identifies the preference or active hold. Keep text and history unchanged. | Expected keyboard input in a reader, navigation, copy and ordinary no-op edits. |

Distinguish setup reports from language server diagnostics about source code.
Repeated keystrokes must never generate a stream of warnings. A host can handle a
report without also getting a console warning. Production keeps the structured
callback and inspection available. A provider that can decide language support
from its registry exposes `supportsLanguage`. Tree-sitter uses the same aliases
and filename fallbacks as parser preparation. Providers that need to load first
are assumed to support the request. A registered alternative highlighter also
suppresses the missing-grammar report.

### Patch a live setting

```ts
import { Editor } from '@singapore-editor/singapore'

const editor = new Editor(host)
slider.oninput = () => editor.update({ fontSize: slider.valueAsNumber })
editor.update({ wordWrap: true, lineHeight: 24 })
editor.update({ readOnly: true })
editor.update({ fontSize: undefined })
```

- Omitted keys keep their values. A supplied value replaces the whole field.
- Explicit `undefined` resets a setting to its built-in or stylesheet default. To restore
  a preset value, pass that value again. There is no hidden preset underneath the patch.
- `plugins` replaces the entire declarative list when present. `[]` clears it.
  `undefined` also resets that list to empty. A patch without `plugins` leaves Find installed.
- `defaultText` and initial session binding belong to construction. Exclude them from
  `update`. Use text operations to load a file or switch sessions.
- Apply related changes together. A font slider must not reopen text, recreate plugins
  or restart a worker. A layout change may reflow rows while keeping the logical viewport.

### Toggle or switch plugins

```ts
import { Editor, folding, lineNumbers } from '@singapore-editor/singapore'
import { minimap } from '@singapore-editor/minimap'

const editor = new Editor(host)
const gutters = [lineNumbers(), folding()]

function showTools(overview: boolean, showGutters: boolean) {
  editor.update({
    plugins: [overview && minimap(), showGutters && gutters],
  })
}
```

Here the application toggles the minimap independently of both gutters. To toggle
something already inside a preset, copy the recipe and make that entry conditional
at its original location.

When a separate owner needs temporary behavior, keep its registration.

```ts
import { Editor } from '@singapore-editor/singapore'
import { codeEditor } from '@singapore-editor/singapore/code'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'
import { tsx } from '@singapore-editor/tree-sitter-languages/tsx'
import { find } from '@singapore-editor/find'
import { minimap } from '@singapore-editor/minimap'

const editor = new Editor(host, codeEditor())
const language = editor.add(typescript())
language.replace(tsx())
const tools = editor.add([minimap(), find()])
tools.replace([find()])
tools.dispose()
language.dispose()
```

Find is already in the code preset, so the tools handle shares its installation.
Disposing the handle leaves the preset's Find active.
Each handle owns one plugin or group. `replace` reconciles just that group.
`dispose` is idempotent and releases only that owner's entries. A declarative update
or framework render cannot remove a live registration. The editor releases all handles
on disposal. `replace([])` disables a group. Restoring it starts new instances for
entries that lost their last owner. No separate enable flag or imperative settings
override stack is needed.

Switching the plugin list leaves top-level preferences alone. Passing a whole
preset to `update` writes each setting it contains again. When switching entire
presets, the host must also reset settings it no longer wants. For example, switching
from a composer to code must restore `height: 'container'` and clear `maxHeight`.
Framework adapters compare the previous and next props and reset removed controlled keys.

## Text and history have explicit operations

A bare editor starts with one editable empty buffer and a caret at offset zero.
`new Editor(host)`, `new Editor(host, { defaultText: '' })` and an immediate
`setText('')` must all accept the first typed character. An explicitly supplied session
keeps its selection and history. A diff projection or saved paint waiting for a document
must not get overwritten by implicit empty text.

### The first document

Separate an editable input from the fact that a document has opened. The implicit
empty session is **pristine** until its first committed edit or explicit load. Focus,
selection and passive plugins leave it pristine. An explicit `defaultText: ''`
already counts as a load. Never infer this state from text length or the dirty flag.

- On first input, keep the edit and its undo entry. Notify document providers once
  with the committed text. Undoing back to empty does not make the session pristine again.
- On first load or attach, preserve decorations staged for that first document. Open
  the language service once with the real text and URI. The
  [replacement check](../../packages/editor/src/editor/document/documentLifecycle.ts)
  distinguishes an open document from a draft maintained solely for input.
- Registering an edit author explicitly claims a buffer. Expose that buffer immediately
  and keep it through the first `syncText`. A later `setText` still replaces the document.
- Once live, `setText` deliberately replaces the document. When fetching a file,
  start with `readOnly: true`, discard obsolete responses, load the text and then
  enable editing. A host that accepts drafts while loading must check for intervening
  edits before replacing one.
- `clear()` releases the document and returns to pristine input, subject to existing
  holds. `detachSession()` stops synchronization and keeps the last snapshot inert
  until load, attach or clear. Neither call disposes a borrowed buffer.

### Choose a text operation

| Intent                     | Proposed call                               | Session and history                                                                           |
| -------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Read a string for saving   | `getText()`                                 | Copies the entire text in O(length). Keep `materializeFullText()` as the explicit equivalent. |
| Inspect a revision         | `getTextSnapshot()`                         | Stable snapshot. Use `readRange(from, to)` for a slice.                                       |
| Open unrelated text        | `setText(text, metadata?)`                  | New anonymous session, fresh history, old peers stay attached to their buffer.                |
| Replace the current buffer | `replaceText(text)`                         | One undoable edit, visible in every attached view.                                            |
| Apply an external value    | `syncText(text)`                            | Same session, incremental edit, no new undo entry, retain scroll.                             |
| Edit a range or batch      | `edit({ from, to, text })` or `edit(edits)` | UTF-16 offsets, exclusive end. A batch makes one undo entry by default.                       |
| Act at the selection       | `insertText(text)`, `undo()`, `redo()`      | Use the same edit and history paths as keyboard actions. Return whether anything changed.     |
| Open or share by identity  | `openDocument(...)`, `attachSession(...)`   | Explicit opt-in. Keep URI, filename and language metadata available for plain text too.       |

Read-only blocks typing, paste, mutating commands, plugin edits, `replaceText` and
history mutations through this view. Navigation, selection and copy still work.
The host can still load text and apply authoritative updates.
Document changes from other views remain visible. Keep the existing guards for provisional
paint, composition and buffer leases.

### Separate text from state

| Listener                       | Contract                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `onTextChange(text)`           | Opt-in whole string for small inputs. Emit once after a committed local text change, including undo and redo.             |
| `onStateChange(state, change)` | State notifications, including selection, load and syntax changes. No implicit string copy.                               |
| `onDidTransaction(listener)`   | The underlying logical transactions before view updates coalesce. Keep snapshots and origin information for integrations. |

The [buffer binding](../../packages/editor/src/editor/document/documentBufferBinding.ts)
records which view authored an edit. The [operation controller](../../packages/editor/src/editor/document/operationController.ts)
delivers the committed snapshot to the string callback only when the final text
change in the batch was local. Both adapters use that same notification.

| Origin                                                     | `onTextChange`                                       | `onStateChange`                      |
| ---------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------ |
| Typing, IME commit, paste, command, undo or redo           | Once per local edit batch                            | Yes                                  |
| Host or plugin calls `edit`, `insertText` or `replaceText` | Once per local edit batch, including multiple carets | Yes                                  |
| Initial construction                                       | No                                                   | Read initial state with `getState()` |
| Load, attach, clear, external `syncText` or peer edit      | No                                                   | On state change                      |
| Selection or syntax change                                 | No                                                   | Yes                                  |
| Rejected edit or unchanged text with no state change       | No                                                   | No                                   |

Subscribe once to the shared buffer when persistence must see every writer. A large-file editor
can inspect changes and call `getText()` at save time. Keep both string methods behind
the [full-text check](../../scripts/check-full-text-boundary.mjs), including calls through aliases.

### Two views of one buffer

```ts
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/singapore'

const buffer = createEditorTextBuffer('one')
const left = new Editor(leftHost)
const right = new Editor(rightHost)
left.attachSession(createEditorBufferSession(buffer))
right.attachSession(createEditorBufferSession(buffer))

left.syncText('two')
left.replaceText('three')
left.undo()
left.setText('four')
```

The two views have independent selections. Both see `two` after undo. The last call
leaves `four` on the left and `two` on the right. Disposing either view leaves the other
usable. The caller continues to own any shared service it supplied.

## Common integrations

### Code and syntax

The [TypeScript example](#add-a-plugin) installs the grammar and the language
service independently. The code preset supplies editing tools, including Find,
without importing a grammar.
`typescript()` registers the TypeScript grammar and its injection dependencies.
The editor selects a language using these rules.

1. Honor an explicit language, including a per-document choice over an editor default.
   Explicit `null` means plain text.
2. Otherwise match the filename or document path against registered languages.
3. For unnamed text with a single primary language plugin, select that language.
   Injection dependencies and preview highlighters do not count as primary languages.
4. With no unambiguous match, stay plain and expose the reason. Reordering languages
   cannot change the result.

Keep `languageId` as metadata. Setting it alone never downloads a provider. When a
requested language has no provider, expose the requested ID, registered languages
and an actionable hint in syntax inspection. Distinguish missing grammars from loading,
worker failures and plain text by choice. A single file does not need the whole catalog.

Use `editor.setLanguage('tsx')` to change the open text's language after installing
`tsx()`. This is shorthand for `configureDocument({ languageId: 'tsx' })`.
Keep the URI, buffer, caret, undo history and editor default. `setLanguage(null)`
selects plain text. `setLanguage(undefined)` clears the per-document override and
resumes selection by the rules above. Recompute syntax and discard obsolete results.

`documentUri` takes precedence over the language service's fallback `uri`. Changing
files redirects the service to the new document. An explicit `documentSync.uriForDocument`
resolver still controls the mapping. The [worker session](../../packages/typescript-lsp/src/worker/session.ts)
passes the open language to [the project host](../../packages/typescript-lsp/src/worker/projectHost.ts).
Changing `main.ts` to TSX invalidates the old parse even if the text is identical.
Clients that use the family IDs `typescript` or `javascript` for JSX files keep
the JSX syntax implied by `.tsx` or `.jsx`. Closing the last overlay restores
filename inference. The [worker tests](../../packages/typescript-lsp/test/documentSource.browser.test.ts)
exercise this switch with JSX enabled.

Structural [Tree-sitter](../syntax/tree-sitter.md), a lexical first paint, a final
highlighter and language services have distinct jobs. They all install through
`plugins`. Preserve the preview-to-final handoff and ignore stale replies after a
language switch. A language server accepts a URI through plain options. Selecting a
grammar alone does not start a language server. A theme object still supports custom
colors and imported VS Code themes. Use `theme: { type: 'dark' }` in this checkout.
The shorter `'dark'` and `'light'` strings are proposed conveniences.

### Investigate concurrent loading

One editor remained in `loading` for at least six seconds on a page with many
editors. The reviewer could not reproduce this with one or two editors and excluded
it from the score. The report does not establish a hang, a cause or a six-second
performance limit.

The [concurrent mount test](../../packages/singapore/test/editorOptions.browser.test.ts)
creates four editors using one TypeScript plugin, disposes one while loading and
checks that all three remaining views reach `ready` with distinct text. This
case passed. The original six-second observation remains unconfirmed.

A separate Chromium check on macOS used an isolated Vite consumer and packed
dependencies. It mounted groups of 1, 2, 8, 16 and 24 TypeScript editors on a fresh
page and again on the same page. Cases included a shared grammar definition,
independent definitions, staggered mounts and disposing every fourth view while
loading. All 114 surviving views reached `ready` and `painted`, kept their own text
and reported no diagnostics. The slowest view took 268 ms from construction.
These timings cover short files and local grammar assets. They exclude language
server startup and remote downloads.

### Markdown

```ts
import { Editor } from '@singapore-editor/singapore'
import { markdownEditor } from '@singapore-editor/singapore/markdown'

const editor = new Editor(host, markdownEditor({ mode: 'reveal' }))
editor.setText('# Notes')
editor.update({ wordWrap: false })
editor.update({ plugins: markdownEditor({ mode: 'preview' }).plugins })
editor.update({ plugins: markdownEditor({ mode: 'reveal' }).plugins })
```

Switching just the plugins preserves the user's wrapping choice. Each call above
supplies the full list for that mode, including its key bindings. If the host adds Find
to the declarative list, include it on both updates. For an independent lifetime,
`editor.add(find())` keeps the registration across both changes.

The recipe supplies Markdown identity, prose input, word wrapping and authoring
shortcuts. `source` shows literal markup, `reveal` supports editing with formatting,
and `preview` displays the read-only article. Switching modes keeps the buffer, selection
and history. Restore focus, Find and editability when Preview releases its hold.
Keep the existing MDX fallback. Remove `visual` from new examples and autocomplete.
Document the [legacy mode migration](../../packages/markdown/README.md#migrating-from-visual).

### Composer

```ts
import { Editor } from '@singapore-editor/singapore'
import { composer } from '@singapore-editor/singapore/composer'

const editor = new Editor(
  host,
  composer({
    placeholder: 'Write a message',
    maxHeight: 160,
    onSubmit: (text) => {
      sendMessage(text)
      editor.setText('')
    },
  }),
)
```

This example assumes synchronous acceptance. The host calls `setText('')` to start
fresh history so undo cannot restore a sent message. Use `replaceText('')` for an
undoable deletion. For async sends, clear only after success and only if the same
draft revision is still active. Keep a failed draft intact.

Pass the current text as the first argument. The second argument provides `intent`,
`event`, a scoped editor handle and touch keyboard information. Preserve alternate submit policies,
suggestion acceptance, Shift+Enter, touch newlines and the IME guard. Only read the full
text on actual submission. The host decides when to clear the draft. Content height,
maximum height, wrapping and prose input live in the recipe. Placeholder and submit
behavior belong to the plugin. Add mentions, Markdown or chips through the same list.

### Diff

```ts
import { Editor } from '@singapore-editor/singapore'
import { diff } from '@singapore-editor/singapore/diff'

const editor = new Editor(host, diff({ original: 'before', modified: 'after' }))
```

The two-string shorthand builds the existing snapshot source. Keep explicit snapshot
and patch sources, split panes and projection callbacks. A snapshot owns its projected
content and enforces read-only viewing. A live diff decorates the host's editable text
through a plugin. The [source types](../../packages/diff/src/browserTypes.ts)
already distinguish these cases.

In split mode the modified pane is the host. Set `fontSize`, `fontFamily` and
`theme` on it once. The original pane follows live changes unless the application
specifies its own values under `splitLayout.paneOptions.original`. The plugin
never writes or restores the host's appearance. The [split tests](../../packages/diff/test/browserDiff.browser.test.ts)
exercise a slider update, a reset and a return to unified mode.

### React and Solid

```tsx
import { useState } from 'react'
import { Editor } from '@singapore-editor/singapore/react'
import { codeEditor } from '@singapore-editor/singapore/code'
import { minimap } from '@singapore-editor/minimap'

export function Field({ overview }: { overview: boolean }) {
  const [value, setValue] = useState('')
  const code = codeEditor()
  return (
    <Editor
      {...code}
      plugins={[code.plugins, overview && minimap()]}
      value={value}
      onChange={setValue}
      style={{ height: 240 }}
    />
  )
}
```

Keep the [component modes](../../packages/editor/src/editor/documentOptionSync.ts)
mutually exclusive in both adapters. Controlled `value` requires `onChange(text)`.
Uncontrolled `defaultValue` can use `onTextChange`. A live `document` carries a
session or buffer and view. A component's controlled `onChange` always means a string.
Use `onStateChange` for the richer state callback in every binding.

The hooks retain `document.text`, `document.defaultText`, selectors and controller
commands. Ordinary component usage needs no document ID or memoization. The adapters
apply external values without echo, defer conflicting host updates during composition
and dispose on unmount. Repeated renders with fresh arrays must keep the live editor,
its workers and imperative registrations.

Keep framework snapshot subscriptions and the original diff pane's renderer in
their own registrations. Replacing the app's plugin list must leave those owners
intact. The [React](../../packages/react/test/useEditor.test.ts),
[Solid](../../packages/solid/test/createEditor.test.ts) and
[split diff](../../packages/diff/test/splitMode.test.ts) tests exercise this
through `editor.update({ plugins: [] })` and the next text or syntax update.

Apply host settings first, then the document, then its controls. A new read-only file
must already reject edits from its first change callback. A selection for a pending
file waits until its offsets fit the text. The same range can apply again when a new
file opens. If text is waiting for IME confirmation, apply the latest controls after
that text. A Solid component can render on the server without reading a browser-only
document getter.

The draft starts with its only possible caret at zero. Repeating the same
selection during a render must leave freshly typed or pasted text intact.
React and Solid compare selection fields by value. When `setText` replaces a
session during composition, a render with identical offsets leaves the new
caret alone. This also applies to subscriptions that allocate a new selection
object on each render. To select the same range again, call
`editor.setSelection(anchor, head)`. A different selection prop also takes effect.
An explicit move or a newer edit cancels an older range, including a move made
by a callback during a deferred update. An application can ask for a new range
based on the committed IME text. The [Solid browser tests](../../packages/solid/test/editor.browser.test.ts)
exercise that case during layout. The [shared draft cases](../../packages/editor/test/factories/draftInput.ts)
check the next two keystrokes in both bindings.

Locking an editor during IME input cancels the current candidate. Unlocking
does not replay it. The [browser input tests](../../packages/editor/test/editContextInput.browser.test.ts)
also cover interrupting composition by resetting a form or moving the editor
into another panel. If the browser ends composition normally on blur, the
current document can receive the completed text. A canceled gesture must
never edit the next document.

When a parent transforms an edit, a single caret at the end of the replaced text
follows the replacement. For example, a parent uppercasing `ß` produces `SS`. The
next key belongs after both characters. The [React](../../packages/react/test/editor.browser.test.tsx)
and [Solid](../../packages/solid/test/editor.browser.test.ts) browser tests check the
text shown by the editor and the values delivered to the parent. Two views keep
independent selections and [share undo history](../../packages/editor/test/batchSyncText.test.ts).

## Writing a plugin

First try a function that returns existing plugins. If the behavior needs its own
state, define it once at module scope. Calling the resulting factory describes an
installation. Each mounted editor gets its own setup and cleanup.

```ts
import { definePlugin, textInput } from '@singapore-editor/singapore'

export const characterCount = definePlugin<{ target: HTMLElement }>({
  name: 'example.character-count',
  setup(scope, options) {
    const render = () => {
      options.get('target').textContent = String(scope.read(textInput).length)
    }
    scope.watch(textInput, render)
    options.watch('target', render)
  },
})
```

Use `characterCount({ target: counter })` in any plugin list. The count measures
UTF-16 code units. Reading `length` avoids copying the document. A watch runs immediately
and when its input changes. The example can render twice on setup. Expensive work should
watch one derived input. The scope owns both subscriptions.

For a display-only transformation, [`inlineReplacements`](../../packages/singapore/README.md#display-inline-replacements)
turns a provider into an ordinary list entry. A plugin that also owns commands or live
options can call `scope.inlineReplacements` in setup. Its registration has `invalidate`
and `dispose`. The [authoring tests](../../packages/singapore/test/pluginAuthoring.browser.test.ts)
exercise independently removable providers over the same text.

Define a command in the plugin that owns the action.

```ts
import { definePlugin } from '@singapore-editor/singapore'

export const timestamp = definePlugin({
  name: 'example.timestamp',
  setup(scope) {
    scope.command({
      id: 'example.timestamp.insert',
      title: 'Insert timestamp',
      shortcut: 'Mod+Shift+I',
      run: () => scope.insertText(new Date().toISOString()),
    })
  },
})
```

Install `timestamp()` and call `editor.dispatchCommand('example.timestamp.insert')`
from a button or use the shortcut. Prefix the ID with the plugin name and a dot.
The registration, command metadata and default binding leave together when the
plugin is removed. The disposable returned by `scope.command` removes the action
early. Use `scope.handle` for an existing command.

The default `mutates: true` keeps the command out of read-only views. Set
`mutates: false` for actions such as opening a panel. Returning `false` declines
the shortcut. A handler that returns nothing accepts it. The host can read
`editor.getContributedCommandDeclarations()` to build a palette.

Build the scope on the existing [reactive inputs and view scope](../../packages/editor/src/createPlugin.ts)
and [typed registries](extension-hooks.md). Give authors typed access to snapshots,
selection, edits, decorations, gutters, commands, language providers and view resources.
Keep dependencies, derived inputs and channels available to advanced plugins.
Keep the raw editor's configuration, document replacement and disposal methods off the
scope. First-party plugins must use the same public hooks as external authors.

`scope.insertText` replaces the selections in one undo step. It refuses
a write while the user composes text, when a text gate closes or when the editor is
read-only. Use `scope.applyEdits` for explicit offsets.

`options.get(key)` reads the latest value. `options.watch(key, fn)` updates an existing
instance, for example when a minimap moves to the left. Event handlers should read the
latest callback at dispatch time. Return a cleanup function or use `scope.onDispose`
for a timer, DOM node or worker that the scope did not create. Abort pending work on
removal. Check the current document revision before publishing async results.

### Calling an installed plugin

One plugin request can serve several editors. Its controls belong to one view.

```ts
import { Editor } from '@singapore-editor/singapore'
import { find } from '@singapore-editor/find'

const editor = new Editor(host, { defaultText: 'two two' })
const tools = editor.add(find())
editor.get(find)?.open()
tools.dispose()
// editor.get(find) now returns null.
```

Find is both a factory and a typed token. `open()` keeps an open widget visible.
`editor.dispatchCommand('find')` toggles it. Look up the controls when the user
presses the button. A removed installation cannot control a later one.

An author can also export a separate `createEditorCapabilityToken<T>(id)`.
Register the implementation with `scope.provideCapability(token, api)`. Read it
through `editor.get(token)` from an app or `scope.get(token)` from another plugin.
Lookup returns `null` when the capability is absent. See the
[timestamp example](../../packages/singapore/README.md#write-a-plugin-in-the-checkout).

State that outlives a view belongs to the caller. Create a
[`TypeScriptLspWorkspace`](../../packages/typescript-lsp/src/workspace.ts), pass
`typescriptLsp({ workspace, uri })` and call `workspace.setWorkspaceFiles(files)`.
The editor releases its subscription without deleting the application's files.

### Multiple owners of one plugin

Resolve each singleton from all **current** owners after mount, `update`, `add`,
`replace` and disposal. The same requests produce the same result in every order.
An unconfigured request asks for presence. A configured request supplies **one
complete option object**. Apply the definition's defaults after this choice.

| Requests for line numbers                          | Effective installation                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| Two bare calls                                     | One default gutter                                                     |
| Bare plus `{ minWidth: 40 }`                       | One gutter with a minimum width of 40                                  |
| Two equivalent explicit requests                   | One configured gutter                                                  |
| `{ minWidth: 40 }` and `{ minWidth: 60 }`          | Report both owners and disable just the disputed gutter until resolved |
| Remove the 60 request                              | The remaining 40 request becomes active                                |
| Remove the 40 request while a bare request remains | Revert to defaults                                                     |

Treat an empty object as bare. Never merge partial configurations from independent
owners. Put the chosen fields in one call. Separate callback closures have distinct
identities even if their source looks alike. Use one owner for the callback or
share a stable reference. Multiple instances require distinct keys supported by
the definition. Diagnose unrelated definitions claiming a single name, including
duplicate package installations. Shortcut contributions are additive by binding.

### How an update preserves state

1. Normalize nested lists and conditional entries. Resolve dependencies before running
   setup. A dependency shared by two plugins stays installed until the last owner leaves.
2. Match by stable definition and optional instance key within one editor. A factory
   describes the same definition on every render. Use its name in diagnostics.
   Never reuse state across unrelated definitions that happen to share a name.
3. Compare fields with `Object.is` unless `definePlugin` supplies a comparator
   in `equals` for that field. Use the same comparator across owners and updates.
   First-party nested data such as `compilerOptions` compares by value. Compare
   callbacks and resource handles by identity. Only a changed field explicitly
   listed in `restartOn` requires a new installation. Otherwise update watches
   together. A changed callback alone must never restart a worker.
4. Release replaced exclusive registrations before a new owner claims them. Mount
   additions, update retained instances and release every removal once. Preserve
   the buffer, undo, selections, scroll and unrelated state. Reordering can move
   gutter lanes without rerunning setup. Use the [binding rules](#who-handles-a-keystroke)
   for keyboard events.
5. Queue reentrant changes until the current pass completes. Unwind partial setup on
   failure. Dispose dependent resources before their providers. Ignore or immediately
   release registrations that arrive after disposal.

For example, changing `minimap({ side: 'right' })` to `minimap({ side: 'left' })`
updates the existing view. Turning it off releases its last registration and worker.
Turning it on again starts a new instance. Neither change should restart TypeScript.

### What survives a failed update

A malformed or cyclic plugin list throws before the editor applies the patch.
Conflicting definitions produce `PLUGIN_CONFLICT` and disable only that name.
If a custom `equals` function throws while comparing two owners, the conflict
identifies both owners and suggests fixing that comparison. The editor keeps
any requested read-only protection in place.

If a factory throws, a `definePlugin` setup fails or a live option watcher
throws during reconfiguration, the editor releases that installation. Other
settings and plugins still take effect. `onDiagnostic` and `editor.inspect()`
identify the plugin and phase under `PLUGIN_FAILED`. The report omits raw
exception text, which can include document content. A host logger can record the
underlying failure. A render with equivalent options leaves the failed plugin
alone. A failed comparison during a live update follows the same rule.
Change the options or remove the last request and add it again to retry.
The [factory test](../../packages/editor/test/configuration.browser.test.ts)
and [authoring tests](../../packages/singapore/test/pluginAuthoring.browser.test.ts)
exercise recovery, including a diagnostic callback that supplies a replacement.

When a projection must prevent edits, specify `requiresReadOnly: true` on
`definePlugin` or use a predicate such as `requiresReadOnly: options => options.mode === 'preview'`.
The editor takes the hold before running setup or option watchers. A failed setup
or a conflict keeps that protection. Removing the last request for protection
restores the application's latest preference. `scope.requireReadOnly()` is useful
for a shorter hold that ends with the live scope. The
[Markdown preset](../../packages/singapore/src/markdown.ts) declares its preview
requirement before the first document loads.

Automatic propagation to dependent plugins and a diagnostic for malformed
requests remain proposals. Low-level contribution hooks have their own
[lifetime rules](extension-hooks.md#scopes).

## One editor implementation

The [browser class](../../packages/editor/src/editor/Editor.ts) owns input, selection,
rendering, session binding and plugin lifetime for every production view.
`@singapore-editor/dom` exports that class and `@singapore-editor/singapore`
re-exports it. Both `/base` exports have been removed. Plugins can change how
the editor behaves without selecting a different renderer. The
[packed consumer checks](../../scripts/umbrella-install.ts) check resolution,
export maps, the installed package files and the number of DOM installations.

The [fixed-row control](../../packages/editor/bench/fixedRows/README.md) remains
outside both packages to reproduce the historical comparison. It has no runtime
entry. The product retains the persistent text model and the
[document on the main thread](../adr/003-document-on-main-thread.md).
`@singapore-editor/core` stays headless.

| Boundary        | What belongs there                                                                                                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bare editor     | Empty input, focus, text and clipboard edits, IME, selection, scrolling, virtualization, undo and redo operations, accessible name, CSS, session binding and plugin lifetime.                      |
| Editor options  | Font, theme, height, wrapping, read-only preference, input metadata and event handlers. Keep optional layout implementations separate where needed. A supported option must work on a bare editor. |
| Opt-in behavior | Additional shortcut packs, line numbers, folding, multiple cursors, Find, matching, Markdown, composer controls, diff, minimap, scope lines, highlighting, LSP and collaboration.                  |
| Preset modules  | Public imports, a few visible defaults and a plugin list. No worker creation, mutable mounted state, custom reconciliation or extra plugin host.                                                   |
| Adapters        | DOM mount and cleanup, prop and signal synchronization, controlled text and selectors. Both adapters use the same option and plugin reconciliation.                                                |

Preserve [browser layout and virtualization](../display/browser-virtualization.md),
including wrapped rows, inline replacements, bidi movement and scroll restoration.
Keep input backends behind the shared edit path. Do not put a second input loop in a
plugin. Extend the [option descriptors](../../packages/editor/src/editor/optionDescriptors.ts)
so one definition drives defaults, validation, equality, resets and adapter updates.
The [live configuration](../../packages/editor/src/editor/configuration/editorConfiguration.ts)
now includes `inputKind` and `wordWrapBreak` so presets can switch writing modes.
Keep document identity and text out of that settings pass.

Reuse the per-editor lifecycle in the [current reconciler](../../packages/editor/src/editor/configuration/pluginReconciler.ts)
and the ownership rules in the [hook inventory](extension-hooks.md). Every worker has
[one owner](worker-topology.md). Importing or describing a plugin starts no worker.
A borrowed service stays alive after a view closes. Expose optional actions through
commands and typed plugin capabilities so the editor class need not import their
implementations.

### What belongs on Editor

The [published DOM package 0.2.21](https://registry.npmjs.org/@singapore-editor/dom/-/dom-0.2.21.tgz)
declares 99 distinct public method names on `Editor`. In autocomplete, `focus()`
competes with rendering methods such as `setInlineMap()`. To reproduce the count,
inspect `package/dist/editor/Editor.d.ts` in that archive. Count each public
instance method with a string name once. Exclude constructors, duplicate overloads
and internal symbol keys.

The first implementation grew to 110 methods by adding everyday names alongside
their predecessors. The current declarations expose **82 named public methods**.
Of these, 19 start with `set`. Sixteen display and input setters have moved off
the editor. Applications use `update`, and framework bindings share the same
[option descriptors](../../packages/editor/src/editor/optionDescriptors.ts).
Eight Find actions moved to [Find controls](../../packages/find/src/types.ts).
The editor also dropped `addPlugin`, `removePlugin`, `setPlugins` and `reconfigure`.
Only the bindings reconcile complete prop snapshots through an internal symbol.
The [migration guide](../base-editor.md#updating-display-settings) lists the replacements.

Keep everyday text, history, focus, selection, language, configuration and lifetime
operations on `Editor`. The two inline-map setters have moved off the class. A
view contributes replacements through the typed scope, and the renderer builds
the map. Expose optional tool actions through the owning plugin's commands
or capability. Preserve advanced use cases by migrating those callers before removing
their old methods. Hiding a method in the website reference still leaves it in
autocomplete.

The [clean consumer](../../scripts/release-consumer/editor-options.ts) verifies
that `getText`, `undo`, `redo`, `focus` and `setLanguage` are available. It also
checks that `setInlineMap`, `setInlineReplacementProvider`, `setFontSize`,
`setWordWrap`, `setHeight`, `openFind`, `getFeature` and the four old configuration
methods are absent.
Review changes to that list by purpose. Use the historical count for comparison
without imposing a method limit.

### Published examples must match the install

At review time, the first [repository README](../../README.md) example imported
`@singapore-editor/singapore/base`. The workspace manifest at the time
declared `./base`, but the [published 0.0.7 archive](https://registry.npmjs.org/@singapore-editor/singapore/-/singapore-0.0.7.tgz)
contains neither that export nor its files. Both manifests said `0.0.7`. The
[workspace manifest](../../packages/singapore/package.json) now omits the subpath.
Check the published map with `npm view @singapore-editor/singapore@0.0.7 exports --json`.

An isolated pnpm 8 install exposed a missing peer of `tree-sitter-md`. Pinning
the peer resolved that case, but pnpm 12 also rejected the transitive Git
dependencies. The parser and its extensions now stay in the worker build.
Markdown ships its constants and grammar assets. The [build script](../../scripts/parser-distribution.ts)
includes the declarations and notices the packages need. The [install check](../../scripts/umbrella-install.ts)
checks for one parser runtime, no extra Git packages and one copy of the DOM editor.

With strict peer checking, pnpm 8.11.0 and 12.29.0 both installed a consumer
that declared only Singapore and Find. TypeScript and Vite accepted the extended,
copied and combined presets. Each example accepted typing and preserved the text
and undo history when its plugins and font size changed.

Until a release contains the new API, lead the install guide with a working root
import and `defaultText` for the advertised version. Label checkout-only examples
and link to their build instructions. Run two separate consumer checks.

1. Install the exact published versions named by the public guide in a clean Vite
   project without workspace aliases. Compile the README and landing page examples,
   bundle their CSS and assets, then type into them in Chromium.
2. Repeat with the candidate tarballs and the proposed release docs. Check both
   declarations and runtime resolution for every documented package subpath.
   Promote those examples to the install guide only once the release is available.

### The first prototype

Test the part most likely to invalidate the design before migrating a package.
On one small editor, wrap a long line, show Markdown `reveal` replacements, and
move a native selection across wrapped mixed-direction text. Commit an IME edit
at a replacement boundary, undo it, resize the host and scroll the selection out
of the mounted rows and back. Repeat in Chromium, Firefox and WebKit. Verify
offsets, caret affinity, copied text and a single undo entry. A screenshot alone
cannot establish these properties.

Use **64 KiB gzip** as a proposed budget for a minimal root import, including
CSS and emitted chunks, measured with the [base benchmark](../performance/modular-editor-2026-12-26/README.md)
recipe. The recorded bare build was 53.7 KiB and the preset was 66.4 KiB. The
proposal gives the base about 10 KiB for the shared contracts while keeping it
below the previous preset. Compare fresh builds under the same toolchain.
Measure a second build with Markdown and wrapping active to show what each adds.

The isolated prototype measured 57,885 bytes gzip with wrapping available and
57,890 with it enabled. It passed the nine rendering cases on Chromium, Firefox
and WebKit on macOS and Linux. This establishes feasibility for the small renderer.
The production editor keeps its existing renderer and makes optional behavior
removable. Its measured cost is higher.

### Current bundle measurements

The bare editor emits **272,024 bytes gzip**, about 200 KiB above the proposed
budget. Enabling wrapping changes that by 5 bytes. Line numbers, folding and
multiple cursors bring their own implementations. The construction API is unified,
but the editor still ships a large set of built-in operations.

The [bundle comparison](../../bench/compare/README.md#browser-api-bundle-sizes)
ran on Linux with Node 26.12.0 and Vite 8.3.1. Sizes are KiB, including CSS,
workers, lazy chunks and any grammars. These totals measure all emitted files.
An application can fetch some of them later or never request them.

| Setup                              |     Raw |  Gzip | Brotli |
| ---------------------------------- | ------: | ----: | -----: |
| Fixed-row benchmark control        |   177.5 |  54.6 |   48.7 |
| `new Editor(host)`                 |   922.7 | 265.6 |  219.8 |
| `wordWrap: true`                   |   922.7 | 265.7 |  220.0 |
| `lineNumbers()`                    |   925.9 | 266.8 |  220.9 |
| `folding()`                        |   969.1 | 279.0 |  230.7 |
| `multiCursor()`                    |   931.5 | 268.4 |  222.0 |
| `basicSetup`                       |   980.7 | 282.4 |  233.2 |
| `composer()`                       |   929.1 | 268.1 |  221.9 |
| `codeEditor()`                     | 1,062.7 | 306.4 |  253.1 |
| Code preset and TypeScript grammar | 3,311.3 | 686.3 |  556.1 |
| Markdown in reveal mode            | 2,186.1 | 650.0 |  545.9 |

Vite retained 283 modules for the bare editor. The [editor layer](../../packages/editor/src/editor)
accounts for 34.4% of the summed `renderedLength` values and
[virtualization](../../packages/editor/src/virtualization) for 32.5%.
These percentages describe the retained source. Rebuild after each extraction
to measure the actual change in compressed size. Start with
[editing actions](../../packages/editor/src/editor/editing/editActions.ts)
and the [keymap](../../packages/editor/src/keymap/presets.ts). Preserve
the same caret, wrapping, IME and history behavior in every configuration.

### Large plain-text files

The [browser comparison](../../bench/compare/README.md#original-browser-entries)
ran on Linux with Chromium 153.0.8010.12. Both builds included the first-input
fix and the same upstream changes through `de23b4991`. The second build also
included the one-editor changes through `f7bd88f1e`. Both used the production
renderer without plugins. Each size had three runs per build.

| Plain text | Median heap increase with the input fix | Median heap increase with the one-editor API |
| ---------: | --------------------------------------: | -------------------------------------------: |
|      1 MiB |                                 2.4 MiB |                                      2.1 MiB |
|     10 MiB |                                12.4 MiB |                                     11.1 MiB |
|    100 MiB |                               112.4 MiB |                                    101.1 MiB |

Each figure is the change in JavaScript heap after garbage collection, from
before creating the fixture to one second after opening it. It includes the
text and excludes native browser memory. The fixture repeats a declaration.
All 18 runs kept the right document length, rendered ten typed characters at
the end and ten in the middle, and scrolled 12,000 pixels. The host was shared,
so these runs support correctness and heap comparisons only. Measure latency
separately on an idle host.

After building in `bench/compare`, run this command in each checkout.

```sh
bun run bench --core --editors singapore --condition noisy --sizes 1,10,100 --repetitions 3 --keys 10 --scroll-frames 60 --timeout 120000 --output ./results/one-editor
```

### Package and size checks

Keep the existing umbrella subpaths for code, Markdown, composer, diff, React and Solid.
Use short factory names from the owning packages. Keep per-language imports so a
TypeScript example does not pull in every grammar. The root import must stay small
even when the package also exports optional factories.

The [packed bundle checks](../../scripts/umbrella-bundle.ts) verify that a bare editor
excludes gutters, folding, interactive multiple cursors, optional syntax, Find, Markdown
and diff. Adding only line numbers still excludes folding code and CSS. A plain composer
also excludes grammar packages, the minimap and code tools. The
[release consumer](../../scripts/release-tarballs.ts) checks the installed declarations
and runs the browser fixtures with React and Solid.

Keep these module checks when filenames change. Recheck first input, first paint,
scrolling and large-file memory as features move. The
[earlier measurements](../performance/modular-editor-2026-12-26/README.md)
describe the fixed-row control and cannot predict the current editor's timings.

## Migration

This is a breaking change. Migrate and test callers before removing the old contracts.
The examples below are target spellings. Keep one canonical spelling in the new guides.

| Current call or type                                                                                | Destination                                                                                                                               |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `@singapore-editor/singapore/base` or `@singapore-editor/dom/base`                                  | Import `Editor` from the corresponding root. Both roots share the constructor.                                                            |
| `kit: codeEditor()` and `plugins`                                                                   | Spread `codeEditor()` into options and group its list with additions in `plugins: [code.plugins, extras]`.                                |
| `onPluginError`                                                                                     | Read the plugin name and phase from `onDiagnostic`. Use the editor logger for details.                                                    |
| `TypeScriptLspPlugin.setWorkspaceFiles`                                                             | Pass an application-owned `TypeScriptLspWorkspace` and call `workspace.setWorkspaceFiles(files)`.                                         |
| `editor.getFeature(token)`, `scope.view.getFeature(token)`                                          | Use `editor.get(token)` or `scope.get(token)`.                                                                                            |
| `editor.openFind()`, `controller.commands.openFind()`                                               | Look up the mounted editor and call `editor.get(find)?.open()`. Use the `find` command to toggle.                                         |
| `DiffPlugin.getProjection()`                                                                        | Proposed lookup through `editor.get(diffCapability)?.getProjection()`.                                                                    |
| `EditorKit`, `EditorFeature`, `defineEditorFeature`, `features`                                     | Plain recipe, plugin factory and `plugins`. Remove the public descriptor layer.                                                           |
| Both `EditorPlugin` types, `createPlugin`, `plugins`                                                | `definePlugin`, scoped setup and one plugin list. Port lifecycle code, including cleanup.                                                 |
| `addPlugin`, `removePlugin`, `setPlugins`                                                           | `add` and its handle, `handle.dispose()`, `update({ plugins })`.                                                                          |
| `reconfigure(fullOptions)`                                                                          | `update(patch)`. For a complete replacement, explicitly reset removed settings and supply the full next list.                             |
| `editability: 'readonly'`, `inputLabel`, `setEditability`                                           | `readOnly: true`, `ariaLabel`, `update({ readOnly })`. Use the same names in adapters.                                                    |
| `setFontSize`, `setTheme`, `setWordWrap`                                                            | `update({ fontSize, theme, wordWrap })`. Migrate reads of setter return values to effective state.                                        |
| `configureDocument({ languageId })`                                                                 | `setLanguage(languageId)` for the current text. Keep `configureDocument` for coordinated metadata changes.                                |
| `getTextSnapshot().materializeFullText()`, `materializeFullText()`                                  | `getText()` for a string. Keep the snapshot path for bounded reads.                                                                       |
| `setContent`                                                                                        | `replaceText` on a buffer. Audit detached rendering separately. Do not mechanically convert it to `setText`.                              |
| `dispatchCommand('undo')` and `dispatchCommand('redo')`                                             | Direct `undo()` and `redo()` for application buttons. Keep command dispatch for keymaps.                                                  |
| Base snapshot `onChange` and full state `onChange`                                                  | Choose `onTextChange`, `onStateChange` or a transaction subscription by intent. Controlled JSX keeps `onChange(text)`.                    |
| `createLineGutterPlugin`, `createFoldGutterPlugin`, `createEditorFindPlugin`, `createMinimapPlugin` | `lineNumbers()`, `folding()` with gutter options, `find()`, `minimap()`.                                                                  |
| `languages`, `typeScript()`, `createTypeScriptLspPlugin()`, `highlighter` and `lsp`                 | `typescript()`, `typescriptLsp({ uri })` and other provider plugins in the same list. Keep the explicit catalog for multi-language hosts. |
| `onSubmit(intent, context)`                                                                         | `onSubmit(text, { intent, editor, ... })`. Audit single-argument callbacks, since both old and new values can be strings.                 |
| `diff({ source: { kind: 'snapshot', original, modified } })`                                        | `diff({ original, modified })` for two strings. The explicit source form stays valid.                                                     |

TypeScript's excess-property checks miss some variables and spreads. During migration,
diagnose obsolete keys with the replacement spelling at the public boundary. Honor
legacy read-only requests during the transition. A conflicting legacy flag must never
silently grant write access. Report ambiguous callbacks for manual migration. Do not
guess their meaning from arity. Keep migration code outside the permanent plugin host.

Audit overlapping names as well as removed exports. In particular, migrate the
[landing samples](../../site/src/landing/samples.ts), [playground](../../site/src/examples/playground/),
consumer fixtures, adapter controllers and diff pane options together. Old kit
results and new preset results must never share a call site.

### Implementation status

- The [empty editor fix](#the-first-document) has its own regression suite and can
  ship separately from the API migration. Explicit authors, saved paint and shared
  sessions have distinct cases.
- The root owns input, wrapping and rendering. Optional plugins supply gutters,
  folding, interactive multiple cursors and syntax. The [fixed-row control](../../packages/editor/test/fixedRowsEditor.browser.test.ts)
  remains isolated in the benchmark.
- The four presets, both bindings, the demos and the packed fixtures use the same
  editor. The [migration guide](../base-editor.md#migrating-the-experimental-base-entry)
  covers the removed exports.
- The production [Markdown input test](../../packages/singapore/test/markdownInput.browser.test.ts)
  exercises the prototype interaction on the root editor. Browser automation covered
  Chromium, Firefox and WebKit. The [large-file runs](#large-plain-text-files)
  cover typing, scrolling and heap usage. Physical IME verification and timing
  on a quiet host remain outstanding.
- For each further extraction, verify absence from the bare bundle, then install and
  remove the plugin on one live editor. Preserve text, selection and undo.

### Documentation is part of the API

Put a working plain editor and a highlighted TypeScript editor above the benchmarks
in the [README](../../README.md). The [quick start](../../site/src/content/docs/docs/start-here/quick-start.md)
should lead with installing the consumer packages, host sizing, automatic CSS,
first edit, reading text and disposal. Move workspace build instructions to
[development](../development.md). Explain client mounting, worker assets and failure
diagnostics next to the examples that need them.

Give people and coding agents the same canonical imports and copyable examples.
Show defaults, reset semantics, history effects, listener payloads and full-string cost
in TypeScript hover docs. Keep the package READMEs, live samples, migration pages,
generated references and cookbook in sync. Check the actual exported declarations
and browser behavior in CI. A snippet that compiles but leaves a supposedly read-only
editor writable must fail.

## Acceptance tests

Run each feature first with plain text or plain options. Add document and framework
variants where identity or sharing changes the result. Tests use package scripts
through `bun run test`. The following outcomes define completion.

| Case                          | Observable result                                                                                                                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One editor                    | Both package roots expose the same constructor and plugin type. No `/base` export remains. Type, paste, compose, select, undo and redo without initialization.                                 |
| Configuration alone           | With `wordWrap: true` and no plugins, a long line wraps. No gutter, grammar, syntax worker or preset loads. Add both plugins, remove both and verify that wrapping and history survive.        |
| Reused options                | A variable containing `readOnly: true` and `ariaLabel` blocks typing, paste, mutating commands and edits, exposes the same accessible name and still allows copy.                              |
| Use, extend, combine and copy | Each recipe type-checks from public imports. Adding a minimap keeps Find. Copying without folding removes its behavior and assets.                                                             |
| Global ownership              | Reorder the plugin list under `fontSize: 16`. The effective value stays 16. Reset to the stylesheet value. Preview release restores the latest read-only choice.                               |
| Updates and registration      | Moving a slider or wrapping a line keeps Find, selections, scroll and undo. Toggle a group, replace a language and dispose one of two owners. Count setup and cleanup calls.                   |
| Authoring                     | Watch a counter, change its target, dispatch a shortcut at multiple carets and remove it. Mount in two views. Test duplicate IDs, a throwing setup, reentrant changes and a late worker reply. |
| Code                          | Verify colors, Find, minimap and a real type error in the dark TypeScript example. Correct the error, then switch to TSX. Reject stale colors and diagnostics.                                 |
| Runtime feedback              | Trigger each of the three setup diagnostics, verify its fix and clear it. Check warning deduplication, hidden hosts, resize recovery and read-only history.                                    |
| Published package             | Both clean Vite installations resolve the documented imports. The copied composer accepts its first character. Check the exported editor type for common methods and leaked view hooks.        |
| Text and autosave             | A selection change emits no text callback. Typing, undo and redo each emit once. No load or sync echo. Verify the two-view sequence and whole-text boundary.                                   |
| Markdown                      | Switch source, reveal and preview while keeping text, history, focus behavior and independent sibling editing. Reject `visual` in new TypeScript.                                              |
| Composer                      | Without `defaultText` or `setText`, type two lines with Shift+Enter and submit both once. Exercise suggestions, touch, IME, placeholder and growth.                                            |
| Diff                          | See deletion and addition rows with both snapshot forms. Check split and live behavior and an empty framework binding.                                                                         |
| React and Solid               | Inline arrays and fresh callbacks preserve mounted instances. Toggling the minimap leaves the syntax worker running. Reject mixed value modes. Unmount releases owned resources.               |

### Cases that distinguish competing designs

- Reach the same set of gutter requests by mount, patch and separate registrations
  in both orders. Assert the same width, diagnostic and cleanup counts. Remove an
  owner and verify the remaining request applies.
- Add a host shortcut to code and composer. Check undo, popup Enter, submit and IME
  confirmation. Removing the new shortcut must preserve the existing bindings.
- Stage decorations and an LSP URI before the first load. Expect the decorations
  to survive and the server to see one open with real text. Also test clear and detach.
- Type 20 characters into controlled React with an inline `compilerOptions: { strict: true }`.
  Expect zero worker restarts. Change a field declared in `restartOn` and expect one.
- Toggle wrap by command, then explicitly patch it back to the original value.
  Repeat under a split diff hold and across a session attachment.
- Keep `main.ts` as the URI, switch to TSX and parse valid JSX. Verify both the
  grammar and the compiler. Switch files and verify the document URI wins.
- Throw during replacement setup. Assert the old exclusive owner is disposed, the
  new service is absent, unrelated changes remain, and a failed preview blocks edits.
- Compile the copied recipes with pnpm and `exactOptionalPropertyTypes`. Reassign
  `wordWrap: true` to a copy, pass an absent maximum height and toggle a nested list.

Use the [umbrella browser tests](../../packages/singapore/test/) as starting fixtures.
Keep the [composer helper](../../packages/singapore/test/composer.browser.test.ts)
free of initialization calls so it exercises the first keystroke.
Repeat the cookbook tests in a clean packed consumer so stale declarations and
workspace-only imports cannot hide failures.

Add negative type fixtures for obsolete keys, a preset inside `plugins`, a setting
inside `plugins`, an update containing `defaultText` and a controlled component
without `onChange`. Exercise both fresh literals and reused typed variables. Protect
the exported declarations as well as runtime behavior.

Run the relevant editor, umbrella and adapter package tests at each step. Before the
cutover, run the [workspace checks](../development.md#run-checks), including
`bun run health` and `bun run check:headless`. Qualify the packed artifacts with
the [release procedure](../development.md#release-package-tarballs). The headless
check must keep browser-only types out of `@singapore-editor/core`.

## Decisions still open for review

The design commits to a single small editor, application-owned options, one plugin
model and presets that consumers can copy. The following details are proposals to
validate with the first implementation.

- Which editing actions and shortcut groups can move out of the bare editor
  without changing ordinary typing, accessibility or platform conventions?
  Compare each change to the [current measurements](#current-bundle-measurements).
- Do real integrations need several independently keyed instances of a first-party
  plugin? Keep singletons as the default and test the need before adding keys
  to each factory.
- How long should diagnostics for obsolete option names remain after migration?
