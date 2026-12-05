### Fixed

- **`@reticlehq/server` — `reticle_replay` failed on a sequence whose later control mounts after an earlier step.** Replay looked up every sub-step before running any, so a control that a select mounts was reported missing. It now runs the steps it found, then looks again. Closes [#2279](https://github.com/reticlehq/reticle/issues/2279).
