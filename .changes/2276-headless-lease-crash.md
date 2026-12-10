### Fixed

- **`@reticlehq/server` — a headless lease that crashed did not recover.** `reticle_lease { action: "acquire" }` failed with `Target crashed`, and a retry failed with `browser has been closed`. The pool now closes the broken browser and tries one time more. If the browser crashes again, the refusal says so and names `headed: true` as the next step. Closes [#2276](https://github.com/reticlehq/reticle/issues/2276).
