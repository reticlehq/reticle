### Fixed

- **`@reticlehq/server` — Session health clears cancelled navigations once the page stays active.** `pendingNavigationMs` ignores a `navigation` pending event after a later non-heartbeat event or document change on the same session. Heartbeats alone keep the pending navigation active. Closes [#2628](https://github.com/reticlehq/reticle/issues/2628).
