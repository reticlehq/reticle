### Fixed

- **`@reticlehq/server` — Replay could miss the first control while the start page was still rendering.** After a page load, replay now waits for the page to settle before it looks for that control. When a state precondition does not hold, the reason includes the current route when available. Closes [#2859](https://github.com/reticlehq/reticle/issues/2859).
