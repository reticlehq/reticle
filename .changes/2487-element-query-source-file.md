### Added

- **`@reticlehq/core`, `@reticlehq/browser`, `@reticlehq/server` — element query `source` now accepts a file without a line number or a `"file[:line]"` string.** `source: { file }` matches every element stamped from that file, `source: "src/App.tsx:12"` parses into `{ file: "src/App.tsx", line: 12 }` (and `"file"` / `"file:line:column"` are supported too) in both `ElementQuerySchema` and the page parser, and the `reticle_assert` predicate grammar names the shape. Closes [#2487](https://github.com/reticlehq/reticle/issues/2487).
