### Fixed

- **`@reticlehq/server`: a slow screenshot no longer holds a replayed step.** Each replayed step waits until its picture is taken, so the next step cannot be in it. When a page was slow to draw itself, that wait lasted as long as the render command, and a suite verify that takes 11 s took 43 s and then timed out. The wait now ends after 2 s. Past it, the step goes on, and the shot carries `takenLate: true`: it may show a later step. No verdict depends on the wait. See [#2872](https://github.com/reticlehq/reticle/issues/2872).
