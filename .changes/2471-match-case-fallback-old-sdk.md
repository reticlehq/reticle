### Fixed

- **`@reticlehq/engine` — case-exact text checks on an older or unversioned page SDK ended `unknown` and told pinned projects to update.** When the page refuses `matchCase`, the engine now normalises whitespace, Unicode, and typography the same way the page matcher does, retries once with `fullText` when a cut description hides the expected text, and names `ignoreCase: true` in the error if the case still cannot be decided. Closes [#2471](https://github.com/reticlehq/reticle/issues/2471).
