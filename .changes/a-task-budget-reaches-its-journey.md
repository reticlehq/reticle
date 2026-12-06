### Fixed

- **`@reticlehq/server` — `maxSteps` could only lower a planned journey's budget, never raise it.** A Harness drive is planned as journeys, and a journey that names no budget got the default 40 turns, whatever the call asked for. Each page costs a few turns of its own, so a six-page checkout ended at its second step. A journey that names no budget now gets the call's `maxSteps`. Without `maxSteps`, it gets the default as before.
