### Fixed

- **`@reticlehq/server` — full-page lease screenshots could omit offscreen cross-origin frames.** Reticle now reports the frame indexes and origins when a capture may omit them. It does not save or compare an uncertain baseline. Scroll each listed frame into view and capture the viewport. Addresses the offscreen case in [#1954](https://github.com/reticlehq/reticle/issues/1954).
