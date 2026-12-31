### Fixed

- **`@reticlehq/server` — `reticle_act { steps }` ran a step without the consequence checks `reticle_act_and_wait` runs.** A batch step reported no finding for a dead click, blamed a background poll that already failed before the step, and skipped the opt-in screen/request advisory. Each step now passes the same facts to the contradiction checks: action, target ref, measured mutations, earlier events, document and edit scope, and the proof a held declaration gives. Closes [#2198](https://github.com/reticlehq/reticle/issues/2198).
