### Fixed

- **`@reticlehq/browser` — unlabelled `<input type="file">` controls now show `"Choose File"` and `[type=file]` in snapshots.** A file input maps to the `button` role, so an unlabelled one rendered as a nameless button and forced agents to guess which control accepts an `upload`. Unlabelled file inputs now default their accessible name to `Choose File`, and all file inputs carry `[type=file]` on their snapshot line. Closes [#2646](https://github.com/reticlehq/reticle/issues/2646).
