# Performance

Singapore's target is to keep a keystroke within one display frame. Measure latency for each file, browser and plugin combination against that budget.

## Measure the complete editor

Start with your production build and representative files. Record cold open time, typing latency, scroll behaviour and retained memory after the view closes. Repeat the same actions with analysis disabled, then with each plugin enabled.

Text-buffer tests measure storage operations. Browser layout, input, highlights and host UI work need editor-level measurements. The December 26 comparison in `docs/performance/modular-editor-2026-12-26` measures the bare editors, each library's preset and different line widths in Chromium. It reports the deployment size separately from time to a first frame.

The historical comparison used a fixed-row prototype. Measure the [current editor](../start-here/quick-start.md#choose-individual-editing-features) with the features your application needs. Adding `basicSetup` includes line numbers, folding and multiple cursors. A full TypeScript editor additionally loads a parser, grammar and worker. Its first visible tokens can arrive before analysis of the entire file.

## Reproduce a result

A public number needs its script, file size and shape, machine, browser and package versions, date, warmup and run count. Compare the same feature set and preserve both wins and losses.

The [stress examples](https://github.com/ShaulLavo/singapore/tree/main/examples/stress) and [research report](https://github.com/ShaulLavo/singapore/blob/main/docs/performance/browser-compare-2026-10-08.md) provide starting points. Any experiment you run is evidence for that setup until broader measurements establish otherwise.

## Separate size from responsiveness

Opening a file is one task. Typing with a language service and minimap is another. Large-file analysis caps and asynchronous work can change the result substantially. Read Large files before choosing an editable or paged path.
