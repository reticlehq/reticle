### Fixed

- **`@reticlehq/server`: a headed lease opened your own Google Chrome on macOS, which aborted with crash dialogs.** This occurred when Chrome was the default browser, or when Playwright's Chromium was missing and Reticle fell back to the installed Chrome or Edge. A headed launch on macOS now skips the installed Chrome and Edge in both cases. It uses Playwright's Chromium, and installs it first when it is not there. Headless launches, other platforms, other default browsers and `RETICLE_CHROMIUM_PATH` do not change. Closes [#2333](https://github.com/reticlehq/reticle/issues/2333).
