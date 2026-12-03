### Fixed

- **`@reticlehq/server` — Session health no longer counts a cancelled navigation as pending forever.** When the browser cancelled an outbound navigation or opened it in another window, `pendingNavigationMs` kept counting the unmatched `navigation` pending event and grew on every call. Now `pendingNavigationMs` ignores a `navigation` pending event once the same session sends later events. Closes [#2628](https://github.com/reticlehq/reticle/issues/2628).
