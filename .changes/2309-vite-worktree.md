### Fixed

- **`@reticlehq/server` saved runs, flows and intents in the wrong worktree when a backend served the page.** If the page does not identify a checkout, Reticle now checks which Vite server supplied its assets. Closes [#2309](https://github.com/reticlehq/reticle/issues/2309).
