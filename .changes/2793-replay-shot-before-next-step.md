### Fixed

- **`@reticlehq/server` — a step screenshot in `reticle_flow_replay` could show the page after the next step.** From the second capture on a tab, the replay started its next step while the picture was still being taken. The replay reported `ok`, but the picture belonged to a later step. Each replayed step now waits until its picture is taken. It does not wait for the file. Closes [#2793](https://github.com/reticlehq/reticle/issues/2793).
