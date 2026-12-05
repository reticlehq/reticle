### Fixed

- **`@reticlehq/server` — a headed lease drove your real Google Chrome on macOS, which aborted with crash dialogs.** This occurred when Playwright's Chromium was missing. A headed launch on macOS now refuses to use an installed Chrome or Edge, and names the install command. Headless launches still use them. Closes [#2333](https://github.com/reticlehq/reticle/issues/2333).
