### Fixed

- **`@reticlehq/server` — `observabilityRegressed` no longer warns on a different route.** `reticle_verify { action: "coverage" }` now tracks the best observability per route (`learned.bestObservabilityByRoute`) instead of using one project-wide high-water mark, so a session on a route with its own instrumentation gap does not get a false regression warning from another healthy route. Fixes [#2844](https://github.com/reticlehq/reticle/issues/2844).
